---
alwaysApply: true
---

- The repository is public: never track PREFIX docs (`docs/clz/`), security review notes or secrets.
- Pin direct dependencies to exact versions and keep `ignore-scripts=true` in every `.npmrc`; SHA-pin GitHub Actions and give every workflow an explicit `permissions:` block.
- Deploy `website/` to Cloudflare Pages, never `extension/`.
