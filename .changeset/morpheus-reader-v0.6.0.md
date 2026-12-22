---
"@alfredo-petri/scriptum": patch
---

Use the Morpheus v0.6.0 documentation reader for the read-only MCP setup and documentation contract. The reader repository, checkout directory and `MORPHEUS_DIR` environment variable use the Morpheus name without aliases; Scriptum no longer reads or discovers the former variable or sibling directory name. Rename the checkout to `morpheus` or set `MORPHEUS_DIR` to `../morpheus`. The library API, migrations and runtime behavior are unchanged. The documentation job runs the larger reader suite in a shallow checkout. `0.5.0` remains reserved for the S3a rotation work tracked in issue #6.
