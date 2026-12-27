# web-hosting-and-saas-admin

Researched: 2026-12-26

## Replacing an exposed API key

- Create the replacement first, move every user of the key to it, check it works, then revoke the old one. An exposed key is revoked at once: accept the downtime where moving its users would take long. OWASP Secrets Management Cheat Sheet, dual-credential rotation and revocation [standard or field body]; GitHub docs, "Remediating a leaked secret" [standard or field body]
- Where the console offers it, deactivate the old key before deleting it: that ends the exposure and can be undone if a missed user breaks. AWS IAM docs, "Update access keys" [standard or field body]
- Then delete it, as an unneeded key is still attack surface. Google Cloud docs, "Best practices for managing API keys" [standard or field body]
- Test the new key, the old key and a made-up one against a free read-only endpoint: only the difference between their answers shows which key is live.
- Research: workflow-core#8590, its closing comment.
