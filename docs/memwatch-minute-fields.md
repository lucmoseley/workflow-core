# memwatch minute line — fields

Each field of the JSON line `~/memwatch.sh` appends to `~/memwatch-minute.jsonl` once a minute. The rules for reading it are in `docs/environment.md` §4; a `§` reference here is to that file.

A field marked **delta** counts since the previous line, and is null on the first line after a start, where its counter went backwards, and, for the CPU fields, where the CPU total did not advance.

| Field | What it holds |
|---|---|
| `ts` | The line's local time, `%Y-%m-%dT%H:%M:%S%z` |
| `load1`, `load5`, `running`, `threads` | Load averages, and runnable and total tasks |
| `psi_cpu_some`, `psi_mem_some`, `psi_mem_full`, `psi_io_some`, `psi_io_full` | The `avg60` of each pressure stall figure |
| `mem_avail_mb` | The guest's `MemAvailable` |
| `mem_free_mb` | The guest's `MemFree` (§5 *Session admission*; #5706) |
| `anon_mb` | `AnonPages` (#4641) |
| `file_mb` | `Cached` + `Buffers`, the page cache, `Shmem` included |
| `shmem_mb` | `Shmem`, tmpfs included |
| `slab_reclaim_mb`, `slab_unreclaim_mb` | `SReclaimable`, `SUnreclaim` |
| `kernel_stack_mb`, `page_tables_mb`, `unevictable_mb` | `KernelStack`, `PageTables`, `Unevictable` |
| `loop_peak_mb` | `memory.peak` of the refill loop's boot unit's cgroup (`user@<uid>.service/app.slice/refill-loop-boot.service`); null where it has none (#5090) |
| `cpu_busy_pct`, `cpu_sys_pct` | **Delta.** CPU busy and system time, of `nproc` × 100 |
| `forks` | **Delta.** Processes created |
| `swap_in`, `swap_out` | **Delta**, from `/proc/vmstat` (#4159). Pages swapped |
| `refault_file`, `refault_anon` | **Delta**, from `/proc/vmstat`. Page refaults |
| `majfault` | **Delta**, from `/proc/vmstat`. Major faults |
| `allocstall` | **Delta**, from `/proc/vmstat`. Entries into direct reclaim |
| `swap_used_mb` | Swap in use |
| `uptime_s` | The VM's seconds since boot |
| `win_avail_mb` | Windows' available memory (#3246) |
| `win_commit_pct` | Windows' commit charge, of its commit limit |
| `win_idle_s` | Seconds since the last keyboard or mouse input to Windows (`GetLastInputInfo`, for §6 *The away-only load*); null where that call fails, the other Windows fields standing |
| `win_pages_in` | Pages read in for hard faults, since the previous Windows reading, on one line only; null where that reading is over 120 s old or a counter went backwards |
| `win_pages_out` | Pages written out to free memory, since the previous Windows reading, on one line only; null where that reading is over 120 s old or a counter went backwards |
| `win_age_s` | Age of the Windows reading the line took |
| `procs`, `node`, `vitest`, `lander` | Processes running at that instant: all, node, vitest, and `scripts/queue-lander.js` |
| `guards` | Nodes running `scripts/guard-*.js` at that instant |
| `tsc` | TypeScript 7's native compiler, or a node running `tsc` or `tsc6`, at that instant |
| `sessions` | §5's count less the daemon's spare, read through `$MEMWATCH_SESSIONS_LIB`, by default `~/workflow-core/scripts/lib/claude-sessions.sh`; null where the count fails |
| `sched` | Each pass's raw scheduler-clock readings (§4) |

The rows `anon_mb` to `unevictable_mb` each sum their `/proc/meminfo` keys, in MB, null where the kernel omits every one.

## The Windows process record

`~/memwatch.sh` appends a line to `~/memwatch-winprocs.jsonl` for each Windows read it makes, about one a minute, above Windows' floor as well as under it, and keeps 28 days (`MEMWATCH_MINUTE_DAYS`). A line is about 1.3 KB, so about 55 MB at 28 days. A read that fails or is cut short while listing leaves no line. <!-- ruling:R8735-1 -->

| Field | What it holds |
|---|---|
| `ts` | When the read's counters arrived, formatted as the minute line's `ts`; that line's `win_age_s` counts back to it |
| `avail_mb` | Windows' available memory, the read behind `win_avail_mb` |
| `free_mb`, `standby_mb`, `modified_mb` | The free and zeroed list, the standby cache (its three priority sets) and the modified list |
| `pool_paged_mb`, `pool_paged_resident_mb`, `pool_nonpaged_mb` | The paged pool, the part of it in physical memory, and the non-paged pool |
| `processes`, `ws_mb` | Every process but the PowerShell doing the read: how many, and their summed working sets |
| `top` | The 20 process names with the largest summed working set, `vmmemWSL` (this VM) among them: `name`, `n` processes of that name, `ws_mb` and `private_mb` |

A working set counts a shared page in every process holding it, so `ws_mb` can exceed what those processes occupy. A process is recorded by name alone, never its window title or command line.
