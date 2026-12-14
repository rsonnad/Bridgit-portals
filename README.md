# Bridgit portals

[Browse all 11 portals](PORTALS.md) · [Machine-readable catalog](catalog.json)

Each folder under `portals/` contains a portal manifest, a changelog and
either an applet package or a standalone portal definition. These definitions
run with Bridgit. The hosted services and client runtime are separate.

## Clone and verify

```sh
git clone https://github.com/rsonnad/Bridgit-portals.git
cd Bridgit-portals
node catalog.mjs
```

The catalog check uses Node.js built-ins. It verifies IDs, versions, changelog
entries and both generated indexes.

## Versioning

Portal versions start at 0.1.0 and advance independently. Package versions
track the applet source. To change a portal, edit its definition, update
`portal.json` and add a matching version heading to `CHANGELOG.md`.
Run `node catalog.mjs --write` and then `node catalog.mjs`.
Tag a release with `portal/<id>/v<version>`, for example
`portal/chef-helper/v0.1.0`.

## License

Copyright 2026 Sponic Garden, Inc. (https://bridgit.cc)

[PolyForm Noncommercial 1.0.0](LICENSE) permits noncommercial use.
Contact support@bridgit.cc for commercial licensing. See [NOTICE](NOTICE).
