"""Advisory EARS (Easy Approach to Requirements Syntax) validator.

Stateless, deterministic, stdlib-only validator supporting canonical RU and EN
EARS templates. Never mutates database state and does not hold normative
approval authority (D-010).
"""

from __future__ import annotations

import re

VALIDATOR_VERSION = "0.1.0"
SUPPORTED_LANGUAGES = frozenset({"ru", "en"})

# Length thresholds for readability / atomicity warnings.
MAX_RECOMMENDED_CHARS = 240
MAX_RECOMMENDED_WORDS = 35

# Vague / non-verifiable terms (advisory warnings).
_VAGUE_EN: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("fast", re.compile(r"\bfast\b", re.IGNORECASE)),
    ("quickly", re.compile(r"\bquickly\b", re.IGNORECASE)),
    ("user-friendly", re.compile(r"\buser[- ]friendly\b", re.IGNORECASE)),
    ("etc.", re.compile(r"\betc\.", re.IGNORECASE)),
    ("as appropriate", re.compile(r"\bas\s+appropriate\b", re.IGNORECASE)),
)

_VAGUE_RU: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("быстро", re.compile(r"(?<!\w)быстр(?:о|ый|ая|ое|ые|ой|ому|ым|ом|ую|ых|ыми)(?!\w)", re.IGNORECASE)),
    ("удобно", re.compile(r"(?<!\w)удобн(?:о|ый|ая|ое|ые|ой|ому|ым|ом|ую|ых|ыми)(?!\w)", re.IGNORECASE)),
    ("по возможности", re.compile(r"(?<!\w)по\s+возможности(?!\w)", re.IGNORECASE)),
    ("и т.д.", re.compile(r"(?<!\w)и\s+т\.?\s*д\.", re.IGNORECASE)),
    ("корректно", re.compile(r"(?<!\w)корректн(?:о|ый|ая|ое|ые|ой|ому|ым|ом|ую|ых|ыми)(?!\w)", re.IGNORECASE)),
)

# Modal obligation verbs.
_EN_MODAL_RE = re.compile(r"\bshall\b", re.IGNORECASE)
_RU_MODAL_RE = re.compile(
    r"(?<!\w)(?:должен|должна|должно|должны|обязан|обязана|обязано|обязаны)(?!\w)",
    re.IGNORECASE,
)

# Leading clause markers for EN and RU.
_EN_CLAUSE_MARKERS = re.compile(
    r"\b(?:where|while|when|if|during)\b",
    re.IGNORECASE,
)
_RU_CLAUSE_MARKERS = re.compile(
    r"(?<!\w)(?:там,\s*где|если\s+включена\s+опция|если\s+предусмотрена|если\s+предусмотрен|если\s+предусмотрено|пока|в\s+состоянии|когда|при|если)(?!\w)",
    re.IGNORECASE,
)

# Single-clause and complex body splitters: "<prefix>, <subject> <modal> <response>"
_EN_SUBJECT_BODY_RE = re.compile(
    r"^(?P<subject>.*?)\b(?P<modal>shall)\b(?P<response>.*)$",
    re.IGNORECASE | re.DOTALL,
)
_RU_SUBJECT_BODY_RE = re.compile(
    r"^(?P<subject>.*?)(?<!\w)(?P<modal>должен|должна|должно|должны|обязан|обязана|обязано|обязаны)(?!\w)(?P<response>.*)$",
    re.IGNORECASE | re.DOTALL,
)


def _diag(
    code: str,
    severity: str,
    message: str,
    *,
    span: tuple[int, int] | None = None,
    expected: str | None = None,
) -> dict[str, object]:
    item: dict[str, object] = {
        "code": code,
        "severity": severity,
        "span": [span[0], span[1]] if span is not None else None,
        "message": message,
    }
    if expected is not None:
        item["expected"] = expected
    return item


def _strip_bounds(text: str, start: int = 0, end: int | None = None) -> tuple[int, int]:
    """Return half-open Unicode code point span of stripped substring."""
    if end is None:
        end = len(text)
    while start < end and text[start].isspace():
        start += 1
    while end > start and text[end - 1].isspace():
        end -= 1
    return start, end


def _trim_trailing_punct(segment: str) -> str:
    return segment.strip().rstrip(".!?;").strip()


def _check_vague_words(text: str, language: str, diagnostics: list[dict[str, object]]) -> None:
    patterns = _VAGUE_EN if language == "en" else _VAGUE_RU
    for term, regex in patterns:
        for match in regex.finditer(text):
            diagnostics.append(
                _diag(
                    "VAGUE_TERM",
                    "warning",
                    f"Vague or non-verifiable term detected: '{term}'",
                    span=(match.start(), match.end()),
                    expected="measurable criterion",
                )
            )


def _check_length(text: str, diagnostics: list[dict[str, object]]) -> None:
    stripped = text.strip()
    words = stripped.split()
    if len(stripped) > MAX_RECOMMENDED_CHARS or len(words) > MAX_RECOMMENDED_WORDS:
        diagnostics.append(
            _diag(
                "TOO_LONG",
                "warning",
                f"Requirement text is overly long ({len(stripped)} chars, {len(words)} words); consider splitting into atomic statements",
                span=_strip_bounds(text),
                expected=f"<= {MAX_RECOMMENDED_CHARS} chars and <= {MAX_RECOMMENDED_WORDS} words",
            )
        )


def _check_en_body(
    text: str,
    body_start: int,
    body_end: int,
    diagnostics: list[dict[str, object]],
    *,
    require_the: bool = False,
) -> bool:
    """Validate '<the> <subject> shall <response>' within text[body_start:body_end]."""
    s, e = _strip_bounds(text, body_start, body_end)
    body = text[s:e]
    if not body:
        diagnostics.append(
            _diag(
                "MISSING_SUBJECT",
                "error",
                "Missing system subject and obligation clause",
                span=(s, e),
                expected="The <system> shall <response>",
            )
        )
        return False

    modal_match = _EN_MODAL_RE.search(body)
    if modal_match is None:
        diagnostics.append(
            _diag(
                "MISSING_OBLIGATION",
                "error",
                "Missing mandatory modal verb 'shall'",
                span=(s, e),
                expected="shall",
            )
        )
        return False

    subject_raw = body[: modal_match.start()].strip()
    response_raw = _trim_trailing_punct(body[modal_match.end() :])

    ok = True
    subject_check = subject_raw
    if require_the and subject_check.lower().startswith("the "):
        subject_check = subject_check[4:].strip()
    elif subject_check.lower() == "the":
        subject_check = ""
    elif subject_check.lower().startswith("the "):
        subject_check = subject_check[4:].strip()

    if not subject_check:
        diagnostics.append(
            _diag(
                "MISSING_SUBJECT",
                "error",
                "Missing system subject before 'shall'",
                span=(s, s + modal_match.start()),
                expected="<system name>",
            )
        )
        ok = False

    if not response_raw:
        diagnostics.append(
            _diag(
                "MISSING_RESPONSE",
                "error",
                "Missing required system response after 'shall'",
                span=(s + modal_match.start(), s + modal_match.end()),
                expected="<system response>",
            )
        )
        ok = False

    return ok


def _check_ru_body(
    text: str,
    body_start: int,
    body_end: int,
    diagnostics: list[dict[str, object]],
) -> bool:
    """Validate '<subject> должен/должна/должно/должны/обязан(а/о/ы) <response>'."""
    s, e = _strip_bounds(text, body_start, body_end)
    body = text[s:e]
    if not body:
        diagnostics.append(
            _diag(
                "MISSING_SUBJECT",
                "error",
                "Отсутствует субъект требования и модальный глагол",
                span=(s, e),
                expected="<Субъект> должен/должна/должно <действие>",
            )
        )
        return False

    modal_match = _RU_MODAL_RE.search(body)
    if modal_match is None:
        diagnostics.append(
            _diag(
                "MISSING_OBLIGATION",
                "error",
                "Отсутствует модальный глагол обязательства (должен/должна/должно/должны/обязан)",
                span=(s, e),
                expected="должен | должна | должно | должны | обязан(а)",
            )
        )
        return False

    subject_raw = body[: modal_match.start()].strip()
    response_raw = _trim_trailing_punct(body[modal_match.end() :])

    ok = True
    if not subject_raw:
        diagnostics.append(
            _diag(
                "MISSING_SUBJECT",
                "error",
                "Отсутствует субъект требования перед модальным глаголом",
                span=(s, s + modal_match.start()),
                expected="<Субъект>",
            )
        )
        ok = False

    if not response_raw:
        diagnostics.append(
            _diag(
                "MISSING_RESPONSE",
                "error",
                "Отсутствует требуемое поведение после модального глагола",
                span=(s + modal_match.start(), s + modal_match.end()),
                expected="<действие>",
            )
        )
        ok = False

    return ok


def _parse_en(text: str, diagnostics: list[dict[str, object]]) -> str | None:
    s, e = _strip_bounds(text)
    core = text[s:e]
    lower = core.lower()

    # Check if there are multiple leading conditional clauses -> complex.
    modal_match = _EN_MODAL_RE.search(core)
    prefix_end = modal_match.start() if modal_match else len(core)
    prefix = core[:prefix_end]

    # Split prefix into comma-separated clauses when analyzing leading markers.
    clause_starts: list[tuple[str, int, int]] = []
    pos = 0
    for part in prefix.split(","):
        ps, pe = _strip_bounds(prefix, pos, pos + len(part))
        seg = prefix[ps:pe]
        pos += len(part) + 1
        seg_lower = seg.lower()
        for kw in ("where", "while", "when", "if"):
            if seg_lower.startswith(kw + " ") or seg_lower == kw:
                clause_starts.append((kw, s + ps, s + pe))
                break

    if len(clause_starts) >= 2:
        # Complex EARS form.
        for idx, (kw, cs, ce) in enumerate(clause_starts):
            cond = text[cs + len(kw) : ce].strip()
            if not cond:
                diagnostics.append(
                    _diag(
                        "MISSING_CONDITION",
                        "error",
                        f"Empty condition after '{kw}'",
                        span=(cs, ce),
                        expected=f"{kw} <condition>",
                    )
                )
        # Validate last clause body after the last conditional comma.
        last_clause_end = clause_starts[-1][2]
        comma_after = core.find(",", last_clause_end - s)
        if comma_after == -1:
            diagnostics.append(
                _diag(
                    "MISSING_OBLIGATION",
                    "error",
                    "Complex EARS statement requires comma before main clause",
                    span=(s, e),
                    expected="..., the <system> shall <response>",
                )
            )
            return "complex"
        body_start = s + comma_after + 1
        if any(kw == "if" for kw, _, _ in clause_starts):
            bs, be = _strip_bounds(text, body_start, e)
            if text[bs:be].lower().startswith("then "):
                body_start = bs + 5
            else:
                diagnostics.append(
                    _diag(
                        "MISSING_THEN",
                        "error",
                        "Missing 'then' after 'if <condition>,'",
                        span=(bs, be),
                        expected="then the <system> shall <response>",
                    )
                )
        _check_en_body(text, body_start, e, diagnostics, require_the=True)
        return "complex"

    if lower.startswith("when ") or lower.startswith("when,"):
        comma = core.find(",")
        if comma == -1:
            diagnostics.append(
                _diag(
                    "MISSING_OBLIGATION",
                    "error",
                    "Event-driven EARS statement requires comma before main clause",
                    span=(s, e),
                    expected="When <trigger>, the <system> shall <response>",
                )
            )
            return "event_driven"
        cond = core[4:comma].strip()
        if not cond:
            diagnostics.append(
                _diag(
                    "MISSING_CONDITION",
                    "error",
                    "Missing trigger condition after 'When'",
                    span=(s, s + comma),
                    expected="When <trigger>",
                )
            )
        _check_en_body(text, s + comma + 1, e, diagnostics, require_the=True)
        return "event_driven"

    if lower.startswith("while ") or lower.startswith("while,"):
        comma = core.find(",")
        if comma == -1:
            diagnostics.append(
                _diag(
                    "MISSING_OBLIGATION",
                    "error",
                    "State-driven EARS statement requires comma before main clause",
                    span=(s, e),
                    expected="While <state>, the <system> shall <response>",
                )
            )
            return "state_driven"
        cond = core[5:comma].strip()
        if not cond:
            diagnostics.append(
                _diag(
                    "MISSING_CONDITION",
                    "error",
                    "Missing state condition after 'While'",
                    span=(s, s + comma),
                    expected="While <state>",
                )
            )
        _check_en_body(text, s + comma + 1, e, diagnostics, require_the=True)
        return "state_driven"

    if lower.startswith("if ") or lower.startswith("if,"):
        comma = core.find(",")
        if comma == -1:
            diagnostics.append(
                _diag(
                    "MISSING_THEN",
                    "error",
                    "Unwanted-behavior EARS statement requires ', then' before main clause",
                    span=(s, e),
                    expected="If <condition>, then the <system> shall <response>",
                )
            )
            return "unwanted"
        cond = core[2:comma].strip()
        if not cond:
            diagnostics.append(
                _diag(
                    "MISSING_CONDITION",
                    "error",
                    "Missing condition after 'If'",
                    span=(s, s + comma),
                    expected="If <condition>",
                )
            )
        body_start = s + comma + 1
        bs, be = _strip_bounds(text, body_start, e)
        if text[bs:be].lower().startswith("then "):
            body_start = bs + 5
        else:
            diagnostics.append(
                _diag(
                    "MISSING_THEN",
                    "error",
                    "Missing 'then' after 'If <condition>,'",
                    span=(bs, be),
                    expected="then the <system> shall <response>",
                )
            )
        _check_en_body(text, body_start, e, diagnostics, require_the=True)
        return "unwanted"

    if lower.startswith("where ") or lower.startswith("where,"):
        comma = core.find(",")
        if comma == -1:
            diagnostics.append(
                _diag(
                    "MISSING_OBLIGATION",
                    "error",
                    "Optional-feature EARS statement requires comma before main clause",
                    span=(s, e),
                    expected="Where <feature>, the <system> shall <response>",
                )
            )
            return "optional"
        cond = core[5:comma].strip()
        if not cond:
            diagnostics.append(
                _diag(
                    "MISSING_CONDITION",
                    "error",
                    "Missing feature condition after 'Where'",
                    span=(s, s + comma),
                    expected="Where <feature>",
                )
            )
        _check_en_body(text, s + comma + 1, e, diagnostics, require_the=True)
        return "optional"

    if lower.startswith("the ") or (modal_match is not None and lower.startswith("the")):
        _check_en_body(text, s, e, diagnostics, require_the=True)
        return "ubiquitous"

    # Unstructured / missing modal verb fallback.
    if modal_match is None:
        diagnostics.append(
            _diag(
                "MISSING_OBLIGATION",
                "error",
                "Text does not match an EARS pattern and is missing 'shall'",
                span=(s, e),
                expected="The <system> shall <response>",
            )
        )
    else:
        diagnostics.append(
            _diag(
                "UNRECOGNIZED_PATTERN",
                "error",
                "Text does not start with a canonical EARS pattern keyword",
                span=(s, e),
                expected="The | When | While | If | Where",
            )
        )
    return None


def _match_ru_clause_keyword(seg: str) -> tuple[str, int] | None:
    """Return (canonical_kind, prefix_len) if segment begins with a RU EARS marker."""
    seg_lower = seg.lower()
    prefixes: tuple[tuple[str, str], ...] = (
        ("optional", "если включена опция"),
        ("optional", "если предусмотрена"),
        ("optional", "если предусмотрен"),
        ("optional", "если предусмотрено"),
        ("optional", "там, где"),
        ("state_driven", "в состоянии"),
        ("state_driven", "пока"),
        ("event_driven", "когда"),
        ("event_driven", "при"),
        ("unwanted", "если"),
    )
    for kind, phrase in prefixes:
        if seg_lower == phrase or seg_lower.startswith(phrase + " ") or seg_lower.startswith(phrase + ","):
            return kind, len(phrase)
    return None


def _parse_ru(text: str, diagnostics: list[dict[str, object]]) -> str | None:
    s, e = _strip_bounds(text)
    core = text[s:e]
    lower = core.lower()

    modal_match = _RU_MODAL_RE.search(core)
    prefix_end = modal_match.start() if modal_match else len(core)
    prefix = core[:prefix_end]

    # Split prefix carefully: handle "Там, где ..." as a single marker phrase.
    clause_hits: list[tuple[str, int, int, int]] = []
    # Find markers at start of prefix or right after comma.
    scan_pos = 0
    while scan_pos < len(prefix):
        # Skip whitespace and leading commas.
        while scan_pos < len(prefix) and (prefix[scan_pos].isspace() or prefix[scan_pos] == ","):
            scan_pos += 1
        if scan_pos >= len(prefix):
            break
        rem = prefix[scan_pos:]
        matched = _match_ru_clause_keyword(rem)
        if matched is not None:
            kind, kw_len = matched
            # Find end of this clause (next comma after keyword).
            comma = prefix.find(",", scan_pos + kw_len)
            clause_end = comma if comma != -1 else len(prefix)
            clause_hits.append((kind, s + scan_pos, s + scan_pos + kw_len, s + clause_end))
            scan_pos = clause_end + 1 if comma != -1 else len(prefix)
        else:
            break

    if len(clause_hits) >= 2:
        for kind, cs, c_kw_end, ce in clause_hits:
            cond = text[c_kw_end:ce].strip()
            if not cond:
                diagnostics.append(
                    _diag(
                        "MISSING_CONDITION",
                        "error",
                        "Пустое условие в составной конструкции EARS",
                        span=(cs, ce),
                        expected="<условие>",
                    )
                )
        last_end = clause_hits[-1][3]
        if last_end >= e:
            diagnostics.append(
                _diag(
                    "MISSING_OBLIGATION",
                    "error",
                    "Составное требование EARS должно содержать главную часть с модальным глаголом",
                    span=(s, e),
                    expected="..., <субъект> должен/должна <действие>",
                )
            )
            return "complex"
        body_start = last_end
        while body_start < e and (text[body_start].isspace() or text[body_start] == ","):
            body_start += 1
        bs, be = _strip_bounds(text, body_start, e)
        if any(kind == "unwanted" for kind, _, _, _ in clause_hits):
            if text[bs:be].lower().startswith("то "):
                body_start = bs + 3
            else:
                diagnostics.append(
                    _diag(
                        "MISSING_THEN",
                        "error",
                        "Отсутствует 'то' после условия 'если ...,'",
                        span=(bs, be),
                        expected="то <субъект> должен/должна <действие>",
                    )
                )
        _check_ru_body(text, body_start, e, diagnostics)
        return "complex"

    # Single leading conditional/context clause.
    if len(clause_hits) == 1:
        kind, cs, c_kw_end, ce = clause_hits[0]
        cond = text[c_kw_end:ce].strip()
        if not cond:
            diagnostics.append(
                _diag(
                    "MISSING_CONDITION",
                    "error",
                    "Отсутствует условие/триггер после ключевого слова EARS",
                    span=(cs, ce),
                    expected="<условие>",
                )
            )
        # For "При <событии> <субъект> должен ..." comma is optional.
        kw_text = text[cs:c_kw_end].lower()
        if kind == "event_driven" and kw_text == "при":
            if ce < e and text[ce : ce + 1] == ",":
                body_start = ce + 1
            elif modal_match is not None and (s + modal_match.start()) > cs:
                # Locate subject before modal if no comma after "При <event>".
                body_start = cs + len(kw_text)
                _check_ru_body(text, body_start, e, diagnostics)
                return kind
            else:
                _check_ru_body(text, c_kw_end, e, diagnostics)
                return kind
        elif kind == "state_driven" and kw_text == "в состоянии":
            if ce < e and text[ce : ce + 1] == ",":
                body_start = ce + 1
            elif modal_match is not None:
                _check_ru_body(text, c_kw_end, e, diagnostics)
                return kind
            else:
                _check_ru_body(text, c_kw_end, e, diagnostics)
                return kind
        else:
            # Find comma separating condition from main clause.
            comma = core.find(",", c_kw_end - s)
            if comma == -1:
                if kind == "unwanted":
                    diagnostics.append(
                        _diag(
                            "MISSING_THEN",
                            "error",
                            "Для шаблона 'Если ..., то ...' требуется ', то' перед главной частью",
                            span=(s, e),
                            expected="Если <условие>, то <субъект> должен/должна <действие>",
                        )
                    )
                else:
                    diagnostics.append(
                        _diag(
                            "MISSING_OBLIGATION",
                            "error",
                            "Отсутствует запятая перед главной частью требования",
                            span=(s, e),
                            expected="<Условие>, <субъект> должен/должна <действие>",
                        )
                    )
                return kind
            body_start = s + comma + 1
            if kind == "unwanted":
                bs, be = _strip_bounds(text, body_start, e)
                if text[bs:be].lower().startswith("то "):
                    body_start = bs + 3
                else:
                    diagnostics.append(
                        _diag(
                            "MISSING_THEN",
                            "error",
                            "Отсутствует 'то' после условия 'Если ...,'",
                            span=(bs, be),
                            expected="то <субъект> должен/должна <действие>",
                        )
                    )
        _check_ru_body(text, body_start, e, diagnostics)
        return kind

    # Ubiquitous RU: "<Субъект> должен/должна/должно/должны/обязан(а) <действие>"
    if modal_match is not None:
        _check_ru_body(text, s, e, diagnostics)
        return "ubiquitous"

    diagnostics.append(
        _diag(
            "MISSING_OBLIGATION",
            "error",
            "Текст не соответствует шаблону EARS и не содержит модального глагола (должен/должна/должно/обязан)",
            span=(s, e),
            expected="<Субъект> должен/должна/должно <действие>",
        )
    )
    return None


def validate_ears(
    text: str,
    language: str = "ru",
    profile_version: str = "1.0",
    target: str | None = None,
) -> dict[str, object]:
    """Validate a requirement statement against canonical advisory EARS templates."""
    diagnostics: list[dict[str, object]] = []

    if language not in SUPPORTED_LANGUAGES:
        diagnostics.append(
            _diag(
                "UNSUPPORTED_LANGUAGE",
                "error",
                f"Unsupported language '{language}'; supported: ru, en",
                expected="ru | en",
            )
        )
        return {
            "status": "fail",
            "advisory": True,
            "pattern": None,
            "diagnostics": diagnostics,
            "validator_version": VALIDATOR_VERSION,
            "profile_version": profile_version,
            "language": language,
            "target": target,
        }

    if not isinstance(text, str) or not text.strip():
        diagnostics.append(
            _diag(
                "EMPTY",
                "error",
                "Requirement text must not be empty",
                span=(0, 0),
                expected="non-empty EARS requirement statement",
            )
        )
        return {
            "status": "fail",
            "advisory": True,
            "pattern": None,
            "diagnostics": diagnostics,
            "validator_version": VALIDATOR_VERSION,
            "profile_version": profile_version,
            "language": language,
            "target": target,
        }

    pattern = _parse_en(text, diagnostics) if language == "en" else _parse_ru(text, diagnostics)
    _check_vague_words(text, language, diagnostics)
    _check_length(text, diagnostics)

    has_error = any(d["severity"] == "error" for d in diagnostics)
    has_warning = any(d["severity"] == "warning" for d in diagnostics)

    if has_error:
        status = "fail"
    elif has_warning:
        status = "warn"
    else:
        status = "pass"

    return {
        "status": status,
        "advisory": True,
        "pattern": pattern,
        "diagnostics": diagnostics,
        "validator_version": VALIDATOR_VERSION,
        "profile_version": profile_version,
        "language": language,
        "target": target,
    }
