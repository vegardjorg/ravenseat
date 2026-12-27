# PREPUSH-SWEEP-1: early full check of main

First list, written while the check runs. This is not proof for a push.

- Commit checked: `cf4cb590328ea607057857242b4ac4579d90b321` (tip of main on 27.12.2026, 22:04)
- Test files in git: 1155 = 1052 in the suite, 70 guard tests, 33 red team
- Run so far: lint, all 70 guard tests, the consistency phase, 719 of the 1052 suite files (the unit project)
- Left: the 333 end-to-end files of the suite, then the red team

| Step | Result |
| --- | --- |
| `npm run lint` | green, 0 errors, 128 warnings |
| guard tests | green, 288 tests: 287 passed, 1 todo |
| consistency phase | green, 4 files, 133 tests |
| unit project | green, 719 files, 18729 passed, 4 skipped |

No red files so far.
