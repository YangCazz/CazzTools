# Security policy

The optional Windows embedded launcher passes a private debugging pipe to the Microsoft Store desktop process it starts. The launcher connects only to the app's local shell and mounts the view in an isolated renderer context. The view receives normalized quota data from the local Codex App Server. Its only requests to the launcher are to refresh usage and open the official usage settings URL.

Use [GitHub private vulnerability reporting](https://github.com/YangCazz/CazzTools/security/advisories/new) to report a vulnerability in CazzTools. Include the affected commit or release, the environment, and enough information to assess the impact. Use synthetic account data in any supporting material.

If private reporting is unavailable, [open a GitHub issue](https://github.com/YangCazz/CazzTools/issues/new) solely to request a private reporting channel. Keep the report and supporting details for that private channel. Keep credentials and personal account data out of both public and private reports.
