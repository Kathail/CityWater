from __future__ import annotations

from app.services.hydrant_flow import color_class, gpm_at_20psi
from app.services.reports import compute_pacp_rehab_score


def test_compute_pacp_rehab_score_tiers_and_caps():
    # Grade 5 structural + high criticality + many defects -> Immediate rehab, defect bonus capped at 20
    score, tier = compute_pacp_rehab_score(structural_qr=5, om_qr=4, criticality=5, defect_count=40)
    assert score == 5 * 20 + 4 * 10 + 5 * 8 + 20
    assert tier == "Immediate rehab"

    # Grade 3 structural -> Short-term plan
    score2, tier2 = compute_pacp_rehab_score(structural_qr=3, om_qr=2, criticality=3, defect_count=3)
    assert score2 == 3 * 20 + 2 * 10 + 3 * 8 + 3
    assert tier2 == "Short-term plan"

    # Low structural/O&M -> Monitor / O&M
    score3, tier3 = compute_pacp_rehab_score(structural_qr=1, om_qr=1, criticality=None, defect_count=0)
    assert score3 == 20 + 10 + 24
    assert tier3 == "Monitor / O&M"


def test_nfpa_291_hydrant_flow_color_classes():
    assert color_class(1600) == "blue"
    assert color_class(1500) == "blue"
    assert color_class(1200) == "green"
    assert color_class(750) == "orange"
    assert color_class(400) == "red"
    assert color_class(None) is None
    assert gpm_at_20psi(60, 40, 1000) == 1454
