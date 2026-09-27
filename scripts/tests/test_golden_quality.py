from testdata.grade_hwpx import grade_quality


def test_quality_rules_accept_preserved_facts_and_unique_sentence():
    expected = {
        "dates_present": ["2026.09.27"],
        "numbers_present": ["1,250,000원"],
        "sentences_exactly_once": ["계약금은 1,250,000원입니다."],
        "template_leaks_forbidden": ["수요조사 : 00억원"],
        "validation_error_count_max": 0,
    }
    text = "2026.09.27 계약금은 1,250,000원입니다."
    assert grade_quality(text, expected, 0, 0) == []


def test_quality_rules_reject_lost_facts_duplicate_sentence_and_leak():
    expected = {
        "dates_present": ["2026.09.27"],
        "numbers_present": ["1,250,000원"],
        "sentences_exactly_once": ["검토 결과를 제출합니다."],
        "template_leaks_forbidden": ["수요조사 : 00억원"],
    }
    text = "2026.09.28 검토 결과를 제출합니다. 검토 결과를 제출합니다. 수요조사 : 00억원"
    errors = grade_quality(text, expected, 0, 0)
    assert any("date" in error for error in errors)
    assert any("number" in error for error in errors)
    assert any("sentence" in error and "2x" in error for error in errors)
    assert any("template leak" in error for error in errors)
