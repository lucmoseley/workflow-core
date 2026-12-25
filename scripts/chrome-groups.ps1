param(
	[Parameter(Position = 0)][string]$Mode,
	[Parameter(Position = 1, ValueFromRemainingArguments = $true)][string[]]$Targets = @()
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

Add-Type -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, WindowsBase -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;

namespace Wfc {
public static class ChromeGroups {
	delegate bool EnumProc(IntPtr h, IntPtr l);
	[DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
	[DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
	[DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
	[DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
	[DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
	// Chrome's dialogs ignore a press within this of opening or of the last early press:
	// https://source.chromium.org/chromium/chromium/src/+/main:ui/views/input_event_activation_protector.cc
	[DllImport("user32.dll")] static extern int GetDoubleClickTime();
	const uint WM_KEYDOWN = 0x100;
	const int VK_ESCAPE = 0x1B;

	// guess: a menu was up within the 0.7 s first waited, near fourfold for a paging machine, #8542
	const int PopupWaitMs = 3000;
	const int PollMs = 100;

	// .NET's UI Automation has no ShowContextMenu, so the COM interface is called by its slot,
	// each read from UIAutomationCore.dll's type library, #8542:
	// https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomationelement3-showcontextmenu
	static readonly Guid Automation8 = new Guid("e22ad333-b25f-460c-83d0-0581107395c9");
	static Guid IidAutomation = new Guid("30cbe57d-d9d0-452a-ab13-7ac5ac4825ee");
	static Guid IidElement3 = new Guid("8471df34-aee0-4a01-a7de-7db9af12c296");
	const int ElementFromHandleSlot = 6, CreatePropertyConditionSlot = 23, FindFirstSlot = 5, ShowContextMenuSlot = 91;
	const int RuntimeIdProperty = 30000, DescendantsScope = 4;
	delegate int ElementFromHandle(IntPtr self, IntPtr hwnd, out IntPtr element);
	delegate int CreatePropertyCondition(IntPtr self, int property, [MarshalAs(UnmanagedType.Struct)] object value, out IntPtr condition);
	delegate int FindFirst(IntPtr self, int scope, IntPtr condition, out IntPtr element);
	delegate int ShowContextMenu(IntPtr self);

	static T Slot<T>(IntPtr o, int n) {
		return (T)(object)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(o), n * IntPtr.Size), typeof(T));
	}
	static void Check(int hr) { Marshal.ThrowExceptionForHR(hr); }

	static bool ShowMenu(IntPtr hwnd, int[] runtimeId) {
		var held = new List<IntPtr>();
		try {
			var unknown = Marshal.GetIUnknownForObject(Activator.CreateInstance(Type.GetTypeFromCLSID(Automation8)));
			held.Add(unknown);
			IntPtr automation, window, condition, element, element3;
			Check(Marshal.QueryInterface(unknown, ref IidAutomation, out automation)); held.Add(automation);
			Check(Slot<ElementFromHandle>(automation, ElementFromHandleSlot)(automation, hwnd, out window)); held.Add(window);
			Check(Slot<CreatePropertyCondition>(automation, CreatePropertyConditionSlot)(automation, RuntimeIdProperty, runtimeId, out condition)); held.Add(condition);
			Check(Slot<FindFirst>(window, FindFirstSlot)(window, DescendantsScope, condition, out element));
			if (element == IntPtr.Zero) return false;
			held.Add(element);
			Check(Marshal.QueryInterface(element, ref IidElement3, out element3)); held.Add(element3);
			Check(Slot<ShowContextMenu>(element3, ShowContextMenuSlot)(element3));
			return true;
		} finally { foreach (var p in held) Marshal.Release(p); }
	}

	static HashSet<IntPtr> TopWindows(IntPtr of) {
		uint pid; GetWindowThreadProcessId(of, out pid);
		var found = new HashSet<IntPtr>();
		EnumWindows((h, l) => {
			uint owner; GetWindowThreadProcessId(h, out owner);
			if (owner == pid && IsWindowVisible(h)) found.Add(h);
			return true;
		}, IntPtr.Zero);
		return found;
	}

	static T Await<T>(Func<T> read, int waitMs = PopupWaitMs) where T : class {
		var waited = Stopwatch.StartNew();
		while (true) {
			var got = read();
			if (got != null || waited.ElapsedMilliseconds >= waitMs) return got;
			Thread.Sleep(PollMs);
		}
	}

	static string Id(AutomationElement e) { return string.Join(".", e.GetRuntimeId()); }

	// The page itself is skipped: its own tree can run to thousands of elements.
	static void Walk(AutomationElement at, Action<AutomationElement, string> seen) {
		var walker = TreeWalker.RawViewWalker;
		for (var e = walker.GetFirstChild(at); e != null; e = walker.GetNextSibling(e)) {
			var cls = e.Current.ClassName;
			if (cls == "Chrome_RenderWidgetHostHWND" || cls == "WebView") continue;
			seen(e, cls);
			Walk(e, seen);
		}
	}

	static List<AutomationElement> OfClass(IntPtr hwnd, params string[] classes) {
		var found = new List<AutomationElement>();
		if (IsWindow(hwnd)) Walk(AutomationElement.FromHandle(hwnd), (e, cls) => { if (classes.Contains(cls)) found.Add(e); });
		return found;
	}

	static List<AutomationElement> InPopups(IntPtr hwnd, HashSet<IntPtr> before, params string[] classes) {
		return TopWindows(hwnd).Where(h => !before.Contains(h)).SelectMany(h => OfClass(h, classes)).ToList();
	}

	static T InMenu<T>(IntPtr hwnd, int[] id, Func<List<AutomationElement>, T> use) where T : class {
		var before = TopWindows(hwnd);
		if (!ShowMenu(hwnd, id)) return null;
		var entries = Await(() => {
			var up = InPopups(hwnd, before, "MenuItemView", "BubbleMenuItemButton");
			return up.Count > 0 ? up : null;
		});
		return entries == null ? null : use(entries);
	}

	static void Dismiss(IntPtr hwnd, HashSet<IntPtr> before) {
		foreach (var h in TopWindows(hwnd)) if (!before.Contains(h)) PostMessage(h, WM_KEYDOWN, new IntPtr(VK_ESCAPE), IntPtr.Zero);
		Await(() => TopWindows(hwnd).IsSubsetOf(before) ? "down" : null);
	}

	static List<string> SavedTabs(IntPtr hwnd, int[] id) {
		var before = TopWindows(hwnd);
		try {
			return InMenu(hwnd, id, items => items.Select(i => i.Current.Name).SkipWhile(i => i != TabsHeading).Skip(1).ToList()) ?? new List<string>();
		} finally { Dismiss(hwnd, before); }
	}

	static Dictionary<string, object> Group(IntPtr hwnd, AutomationElement e, string kind, List<string> tabs) {
		return new Dictionary<string, object> { { "hwnd", (long)hwnd }, { "id", Id(e) }, { "kind", kind }, { "name", e.Current.Name }, { "tabs", tabs } };
	}

	// The extension names each group Claude, a one-character state mark before it.
	static readonly Regex OpenGroup = new Regex(@"^(Focused on )?\s*(Shared )?group \S{0,2}Claude \u2013 \d+ tab", RegexOptions.IgnoreCase);
	static readonly Regex SavedGroup = new Regex(@"^\s*(Shared )?\S{0,2}Claude group \u2013 Closed$", RegexOptions.IgnoreCase);
	static readonly Regex BlankTab = new Regex(@"^New tab\b", RegexOptions.IgnoreCase);
	// guess: a closing tab's slide-out, #8542
	const int EmptiedWaitMs = 1000;
	const string TabsHeading = "Tabs in group";
	const string DeleteEntry = "Delete group";

	// Every window of a profile shows the same saved groups, so one bar a profile is read.
	public static Dictionary<string, object> Read(string[] profiles) {
		var groups = new List<object>();
		var bars = new List<long>();
		foreach (var profile in profiles) {
			var hasBar = false;
			foreach (var n in profile.Split(',').Select(long.Parse)) {
				var hwnd = new IntPtr(n);
				var found = OfClass(hwnd, "TabGroupHeader", "SavedTabGroupButton", "SavedTabGroupBar");
				var readsBar = !hasBar && found.Any(e => e.Current.ClassName == "SavedTabGroupBar");
				if (readsBar) { hasBar = true; bars.Add(n); }
				foreach (var e in found) {
					var name = e.Current.Name;
					var cls = e.Current.ClassName;
					if (cls == "TabGroupHeader" && OpenGroup.IsMatch(name)) groups.Add(Group(hwnd, e, "open", new List<string>()));
					else if (readsBar && cls == "SavedTabGroupButton" && SavedGroup.IsMatch(name)) groups.Add(Group(hwnd, e, "saved", SavedTabs(hwnd, e.GetRuntimeId())));
				}
			}
		}
		return new Dictionary<string, object> { { "groups", groups }, { "bars", bars } };
	}

	// Chrome puts one new tab in a window whose every tab went with the group.
	public static bool IsBlank(long n) {
		return Await(() => {
			var tabs = OfClass(new IntPtr(n), "Tab");
			return tabs.Count == 1 && BlankTab.IsMatch(tabs[0].Current.Name) ? "blank" : null;
		}, EmptiedWaitMs) != null;
	}

	static void Invoke(AutomationElement e) { ((InvokePattern)e.GetCurrentPattern(InvokePattern.Pattern)).Invoke(); }

	static AutomationElement DeleteIn(IEnumerable<AutomationElement> entries) {
		return entries.FirstOrDefault(i => i.Current.Name == DeleteEntry);
	}

	public static bool Delete(long n, string id) {
		var hwnd = new IntPtr(n);
		var before = TopWindows(hwnd);
		try {
			InMenu(hwnd, id.Split('.').Select(int.Parse).ToArray(), items => {
				var entry = DeleteIn(items);
				if (entry != null) Invoke(entry);
				return entry;
			});
			// Chrome asks first, unless the profile's "Don't ask again" is ticked.
			return Await(() => {
				var asks = DeleteIn(InPopups(hwnd, before, "MdTextButton"));
				if (asks != null) {
					Thread.Sleep(2 * GetDoubleClickTime());
					Invoke(asks);
				}
				return OfClass(hwnd, "TabGroupHeader", "SavedTabGroupButton").Any(e => Id(e) == id) ? null : "gone";
			}) != null;
		} finally { Dismiss(hwnd, before); }
	}
}
}
'@

if ($Mode -eq 'read') { $answer = [Wfc.ChromeGroups]::Read($Targets) }
elseif ($Mode -eq 'delete') {
	$left = @($Targets | Where-Object {
			$hwnd, $id = $_ -split ':'
			-not [Wfc.ChromeGroups]::Delete([long]$hwnd, $id)
		})
	$hwnds = @($Targets | ForEach-Object { [long]($_ -split ':')[0] } | Select-Object -Unique)
	$answer = @{ left = $left; blank = @($hwnds | Where-Object { [Wfc.ChromeGroups]::IsBlank($_) }) }
}
else { throw 'usage: chrome-groups.ps1 read <hwnd>,<hwnd>... | delete <hwnd>:<id>...' }
$answer | ConvertTo-Json -Compress -Depth 5
