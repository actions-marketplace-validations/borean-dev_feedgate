# FeedGate

**Validate supplier and ecommerce CSV feeds against versioned contracts, catch schema drift, and split valid vs quarantined rows automatically.**

- Instant browser validator & contract inferrer: **https://feedgate.borean.dev**
- Zero runtime dependencies. Supports schema inference, cross-file reference checks, SARIF output, formula-safe CSV splitting, CLI, and GitHub Action.

## Quick Start

### Run with Bun
```bash
# 1. Infer a starter JSON contract from a clean CSV
bunx github:borean-dev/feedgate infer catalog.csv -o contract.json

# 2. Validate incoming supplier feeds and split clean vs rejected rows
bunx github:borean-dev/feedgate check incoming.csv --contract contract.json --out-dir ./out
```

### Standalone Linux x64 Binary
Download `feedgate-linux-x64` from [Releases](https://github.com/borean-dev/feedgate/releases/latest).

### GitHub Action
```yaml
- name: Validate supplier CSV feed
  uses: borean-dev/feedgate@v1
  with:
    file: data/supplier-feed.csv
    contract: contracts/supplier.json
    format: sarif
    out-dir: ./validated
```

## Hosted Contract Workspaces & Drift Alerts
Manage versioned supplier contracts, run history, and drift alerts at **https://feedgate.borean.dev** (`support@borean.dev`).

## License
MIT — Copyright (c) 2026 [Borea](https://borean.dev).
