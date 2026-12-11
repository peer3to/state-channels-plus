# Farm gate runs of 2026-12-04

One summary per run of the "Run of 2026-12-04" table in `docs/light-client-report.md`, made from
the runner's `run-metrics.json` and its `error_*` logs. Each run is matched to the table by its task
count, which is distinct for every run. The raw logs (about 280 MB, 250 MB of them run 3's) stay in
the bench archive outside the repository, shared on request.

| Run | SDK         | Light client | Summary                  |
| --- | ----------- | ------------ | ------------------------ |
| 3   | `23eca05ff` | on           | [run-3.md](run-3.md)     |
| 4   | `0f6e452ef` | off          | [run-4.md](run-4.md)     |
| 5   | `0f6e452ef` | on           | [run-5.md](run-5.md)     |
| 6   | `001c0de75` | off          | [run-6.md](run-6.md)     |
| 7   | `001c0de75` | on           | [run-7.md](run-7.md)     |

Run 3: the report counts 30 failing, from the runner's console, which was not kept. The run
directory holds a failing log for 28 of them; the other 2 have no log there. Run 3 also holds the
logs of 21 attempts that starved or failed and then passed on a retry.
