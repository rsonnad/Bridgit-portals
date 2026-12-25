# Bridgit portals

[Browse the 12 packages and 1 layout entry](PORTALS.md) · [Machine-readable catalog](catalog.json)

Each folder under `portals/` contains a portal manifest, a changelog and
either an applet package or a website layout entry. The layout entry
(`portals/dog`) cannot be installed. These definitions
run with Bridgit. The hosted services and client runtime are separate.

## Clone and verify

```sh
git clone https://github.com/rsonnad/Bridgit-portals.git
cd Bridgit-portals
node catalog.mjs
```

The catalog check uses Node.js built-ins. It verifies IDs, versions, changelog
entries and the generated indexes, each package's format, permission names and
card hashes, and runs Bridgit's published applet practice evaluator
(vendored in `tools/practices/`) over every package. Pull requests run the same
checks.

## Configuration

[CONFIGURATION.md](CONFIGURATION.md) lists every portal's settings with their
defaults and limits, and the values its package fixes. The check fails for a
setting without a label or default, or one that nothing uses.

## Versioning

Portal versions start at 0.1.0 and advance independently. The packages under
`portals/<id>/package/` are generated from Bridgit's applet source; changes are
made there and exported here, never edited in place. To release a portal, update
`portal.json` and add a matching version heading to `CHANGELOG.md`.
Run `node catalog.mjs --write` and then `node catalog.mjs`.
Tag a release with `portal/<id>/v<version>`, for example
`portal/chef-helper/v0.1.0`.

## License

Copyright 2026 Sponic Garden, Inc. (https://bridgit.cc)

[PolyForm Noncommercial 1.0.0](LICENSE) permits noncommercial use.
The licence covers every folder in this repository.
Contact support@bridgit.cc for commercial licensing. See [NOTICE](NOTICE).
