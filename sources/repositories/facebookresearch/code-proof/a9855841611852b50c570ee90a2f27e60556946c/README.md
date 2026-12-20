# code-proof

Find bugs in real code with Lean 4, and prove their absence in C. Builds on the axiomatic basis for computer programming introduced by Sir Charles Antony Richard (Tony) Hoare (1934–2026).

Every report states the lane used, the scope of the theorem, and what remained unchecked. Never describe code as "verified" or "guaranteed" without those limits.

| Lane | Goal | How it works | Languages | Typical time | Interaction |
|---|---|---|---|---|---|
| **breeze** | Find bugs | Encodes a few functions in a small imperative Lean model, logs each simplification in `LEDGER.md`, proves or refutes the spec, and replays counterexamples on the real code | Any | Minutes | Low; runs autonomously |
| **flight** | Find bugs across many functions and protocols | Translates code mechanically into a Lean semantics tested against the language's compiler/interpreter, proves functions equal to Lean models, and proves or refutes multi-function properties over them (Leanified Hoare Logic, LHL) | Any (15 bootstrapped example semantics and frontends; all grow on demand) | Days to weeks | Pauses for property approval and semantics extensions |
| **cert** | Prove absence of bugs | Extracts C into CompCert's formal C semantics (`Csem`) and proves absence of undefined behaviour, postconditions, or any-client library contracts in Lean | C only (Linux x86_64) | Days to weeks | Pauses for assumptions and proof gaps |

**What a theorem guarantees.** Breeze and flight primarily find bugs: a replayed counterexample proves a real bug, while a proof only holds as far as the encoding (breeze) or tested semantics (flight) matches the real code. Cert proves absence of undefined behaviour in CompCert's `Csem` plus the stated spec for the extracted C file. Its trusted base is the Lean port of `Csem`, the libc specs, the C front end, the theorem statement, and any SafeC edits; it does not cover signed overflow (which wraps in `Csem`), termination, stack overflow, unmodelled concurrency, or compiler binaries.

**Self-contained.** `skills/code-proof/` holds breeze's Lean package (from [leanified-hoare-logic](https://github.com/facebookresearch/leanified-hoare-logic)), flight's semantics (`semantics/`), and cert's verifier (`proofcert/`, from [proofcert](https://github.com/facebookresearch/proofcert)); `skills/code-proof/PINS.toml` records the commit for each component.

**Included flight semantics are bootstrapped examples, not complete language specs.** The 15 shipped languages (`C`, `C++`, `C#`, `Erlang`, `Go`, `Hack`, `Java`, `JavaScript`, `Kotlin`, `OCaml`, `PTX`, `Python`, `Rust`, `Swift`, `TypeScript`) are starting points that the agent extends on demand and checks against each language's pinned compiler or interpreter (see [`skills/code-proof/semantics/README.md`](skills/code-proof/semantics/README.md)).

When flight must add a construct or grow a language, it extends that `semantics/` directory itself, on a `dev` branch, and offers the tested batches upstream as pull requests (flight step 4, `semantics/AGENTS.md`). Project-specific APIs belong in `.code-proof/flight/Overlay/`.

## Install

Any of these options installs the identical folder:

| Harness | Command |
|---|---|
| Claude Code (plugin) | `/plugin marketplace add facebookresearch/code-proof`, then `/plugin install code-proof@code-proof` |
| Claude Code, Codex, pi, Cursor, Gemini CLI, GitHub Copilot, OpenCode, and other Agent Skills harnesses | `npx skills add facebookresearch/code-proof` (add `-g` for every project, `-a <agent>` for one harness) |
| GitHub Copilot, Claude Code, Cursor, Codex, Gemini CLI | `gh skill install facebookresearch/code-proof code-proof` |
| From a clone or extracted archive | `bash install.sh` (copies `skills/code-proof` to `~/.agents/skills/code-proof` and `~/.claude/skills/code-proof`) |

Afterwards, ask your agent to check a function:

- **Quick check (breeze — minutes, any language):**
  ```text
  Use the code-proof skill in breeze lane to check parse_header
  in src/parser.c against its docstring.
  ```
- **Multi-function check (flight — any language; 15 bootstrapped example semantics and frontends, extended on demand):**
  ```text
  Use the code-proof skill in flight lane on src/ringbuf.cpp to
  look for bugs in push/pop: out-of-bounds access and FIFO order.
  ```
- **CompCert C proof (cert — C safety or any-client library contract):**
  ```text
  Use the code-proof skill in cert lane on src/decode.c to prove
  no undefined behaviour in CompCert Csem for all valid inputs.
  ```

Alternatively say *"Use the code-proof skill on …"* — once preflight completes, it suggests the appropriate lane and seeks approval before starting. Preflight (`skills/code-proof/scripts/preflight.sh`) examines tools for each lane first and reports anything missing.

## Requirements

`prerequisites.json` enumerates them together with installation guidance:

- **all lanes:** bash, python3 3.11+, git, jq, and Lean via [elan](https://github.com/leanprover/elan) (the toolchain in `skills/code-proof/semantics/lean-toolchain`);
- **breeze and preflight before lane selection:** `python3` 3.11+ runs the Breeze checker and replay (offline, standard library only); direct `--lane flight` and `--lane cert` checks do not require it;
- **flight:** network access on first use, for what Lake fetches (Mathlib and FloatLib, at the revisions in `lake-manifest.json`); each language's pinned reference implementation (e.g. clang for C and C++); Go for the statement-pinning tools (`skills/code-proof/scripts/setup-pin-tools.sh`);
- **cert:** Linux x86_64, gcc (the C preprocessor) and rustc (preflight builds the C extractor, `proofcert/compcert-port/tools/csyntax2sexp-rs`, with it).

## What you get back

**Breeze** produces output under `.code-proof/breeze/<name>/` (your source remains untouched) containing `REPORT.md`, `LEDGER.md`, `Verify.lean`, plus native `difftest/` and `replay.*` scripts. Example report:

```markdown
# retry_count — breeze lane: bug confirmed

`retry_count` makes one more attempt than `max_attempts` allows:
when `failures >= max_attempts`, it returns `max_attempts + 1`.
Example: `retry_count(1, 1)` returns `2` (docstring says at most 1).
- Lean: `retry_count_not_ok` passed `breeze_check.py` (no sorry,
  standard axioms only).
- Native check: 67/67 inputs agreed with Python; `replay.py` hit `2`.
- Not covered: termination.
```

**Flight** creates `.code-proof/flight/` (your source remains untouched) holding mechanical translations (`Translated/`), models, proofs (`ProofsLib/`, `Props/`), `STATUS.md`, and `TRUST.md`.

**Cert** creates `.code-proof/cert/` (your source remains untouched) containing the committed C extraction (`*Src.lean`, `*Prog.lean`, `*Names.lean`), trusted specifications, WP proofs, non-vacuity witnesses, `C_MODIFICATIONS.md`, and `./check.sh` (which validates `lake build`, absence of `sorry`, axioms, kernel replay, and re-extraction).

## Progress visuals and proof graphs (flight lane)

In flight lane, the agent generates static PNG/SVG progress charts and proof-dependency graphs from `STATUS.json`, `obligations.toml`, and `TRUST.md` with no local server (`references/progress-visuals.md`). Profiling and history helpers live in `scripts/lean-profile.py` and `scripts/backfill-history.py`.

## Layout

```
.claude-plugin/      plugin.json and marketplace.json (Claude Code)
skills/code-proof/   SKILL.md, breeze/, flight/, cert/, scripts/,
                     references/, templates/, PINS.toml
  semantics/         flight's Lean semantics (15 languages), tools/,
                     ci/, corpora/, README.md, AGENTS.md
  proofcert/         cert's verifier: compcert-port/ (CompCert 3.17
                     Csem + C extractor) and verifier/ (SafeCompCert)
ci/check-skill.sh    skill checks (.github/workflows/skill.yml)
install.sh           copies into ~/.agents/skills and ~/.claude/skills
```

## Security and local execution

- **Local code execution:** Lean runs code during compilation (`#eval`, macros), and breeze replays / flight oracles compile and run the checked code with small local drivers (`cc`, `rustc`, `python3`). The skill has no sandbox of its own; rely on your agent harness's Bash permission prompts and run against untrusted code in a disposable worktree or container.
- **Checker scope:** `audit.sh` and `breeze_check.py` reject `sorry`, extra axioms, and shortcuts in accepted proofs, after Lean compiles the file.
- **Files written:** outputs go under `.code-proof/{breeze,flight,cert}/` inside the target checkout, Lean build caches inside the installed skill directory, and `~/.cache/`. The skill does not modify the checked source.
- **Network:** no background server or telemetry. Network access is only used when Lake fetches pinned dependencies (Mathlib, FloatLib) on first flight build.

## Related repositories

- [facebookresearch/leanified-hoare-logic](https://github.com/facebookresearch/leanified-hoare-logic) — Leanified Hoare Logic (`LHL` / `LHLConc`), the imperative language and logic used by the breeze lane.
- [facebookresearch/proofcert](https://github.com/facebookresearch/proofcert) — the CompCert `Csem` verifier core and C-to-Lean exporters used by the cert lane.
- [facebookresearch/lean-compcert](https://github.com/facebookresearch/lean-compcert) — the full Lean 4 port of CompCert 3.17 (x86-64).

## License

- Apache License 2.0 ([`LICENSE`](LICENSE)) covers this repository, except as noted below.
- **`skills/code-proof/proofcert/`** has its own [`LICENSE`](skills/code-proof/proofcert/LICENSE) and [`NOTICE`](skills/code-proof/proofcert/NOTICE): files translated from CompCert 3.17's LGPL-dual files (`compcert-port/`, including the C extractor) fall under the GNU Lesser General Public License 2.1 or later; the remainder is Apache-2.0. No file covered solely by CompCert's non-commercial licence is included.
- **`skills/code-proof/semantics/`** models only the public APIs of the libraries it covers; their headers are fetched at pinned releases for testing, never copied in.
- Lake fetches Mathlib (Apache-2.0) and FloatLib (see its repository) at build time using the revisions in `skills/code-proof/semantics/lake-manifest.json`; neither belongs to this repository.
