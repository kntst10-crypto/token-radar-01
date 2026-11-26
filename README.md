# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/kntst10-crypto/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/kntst10-crypto/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Launch Radar: every protocol in a sealed DefiLlama snapshot that records no token yet, ranked by what its launch would be worth. The value model is a size curve fitted on the snapshot's own 128 traded tokens; three further terms (category, growth, age) were offered and dropped by two held-out tests, and the tests are printed on the dashboard. Age prices the launch odds from the peers' record instead. All 758 protocols are accounted for: 198 ranked, 416 already trading and set aside, 144 derivative products of traded tokens set aside with their reasons. Each ranked row carries a costed, timed farm plan and a FARM / THIN / SKIP verdict under stated assumptions.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Reads the snapshot, writes `out/board.json`, `out/data.js`, `out/dashboard/`, `out/screenshots/` and `out/dossier.json`. Node 22, standard library only, deterministic: two runs write the same bytes. Open `out/dashboard/index.html` in a browser (no network needed) for the board, a detail view per protocol, and filters.

---

Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards
