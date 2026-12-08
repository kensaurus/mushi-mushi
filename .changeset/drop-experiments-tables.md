---
"mushi-mushi": minor
---

Self-hosted databases upgraded by `mushi-mushi selfhost up` drop the retired Experiments tables (`experiments`, `experiment_variants`, `experiment_assignments`), as the 1.43.0 upgrade note said. Their rows are kept in `mushi.mb118_experiments_backup` for one release. A database with any experiment assignment stops the upgrade instead and changes nothing: export the assignments first, or stay on 1.43.
