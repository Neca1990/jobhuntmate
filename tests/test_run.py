import re
from datetime import datetime, timezone

import pytest

from conftest import MemoryStore
from engine import channels, run as engine_run
from engine.brand import ROOT, name
from engine.models import Job

NOW = datetime(2026, 11, 5, 10, 0, tzinfo=timezone.utc)  # 11:00 in Belgrade and Berlin


def job(title, location, regions=None, remote=True, url=None):
    slug = re.sub(r"\W+", "-", title + location)
    return Job(source="fake", url=url or f"https://jobs.example/{slug}", title=title,
               company="Acme " + location, location=location, regions=regions or [], remote=remote, posted_at=NOW,
               description_text=f"{title}. Manual and automation testing with Selenium.")


POSTINGS = [
    job("Senior QA Engineer", "Remote - Europe", ["Europe"]),
    job("QA Automation Engineer", "Beograd (hibrid)", ["Beograd"], remote=False),
    job("QA Engineer", "Remote - United States", ["United States"]),
    job("Senior Backend Developer", "Remote - Europe", ["Europe"]),
]


@pytest.fixture
def berlin_user(user):
    return {**user, "id": "u2", "name": "Test Two", "language": "en", "country": "DE",
            "channels": {"telegram": {"chat_id": 222}},
            "searches": [{**user["searches"][0], "locations": ["remote", "city:berlin"]}]}


@pytest.fixture
def fake_site(monkeypatch):
    calls = []

    def fetch(src, ctx):
        calls.append(ctx)
        return list(POSTINGS)

    monkeypatch.setattr(engine_run, "shared_config", lambda store=None: shared(fake_sources()))
    monkeypatch.setitem(engine_run.COLLECTORS, "fake", type("M", (), {"fetch": staticmethod(fetch)}))
    monkeypatch.setitem(engine_run.COLLECTORS, "rsonly", type("M", (), {"fetch": staticmethod(fetch)}))
    monkeypatch.setattr(engine_run.employer, "check", lambda *a: {"status": "unknown"})
    monkeypatch.setattr(engine_run, "summarize", lambda job, w, l, lang, country, known: ("", "none"))
    monkeypatch.setattr(engine_run.time, "sleep", lambda s: None)
    return calls


def fake_sources():
    return {"sources": [{"id": "fake", "name": "Fake board", "min_interval_hours": 2},
                        {"id": "rsonly", "name": "Serbian board", "min_interval_hours": 2, "countries": ["RS"]}]}


def shared(sources):
    """The real taxonomy and language list, with fake sites and no company boards."""
    from engine import store
    return {"taxonomy": store.load_json(store.CONFIG / "taxonomy.json", {}), "sources": sources,
            "languages": store.load_json(store.CONFIG / "languages.json", {"languages": []})["languages"],
            "companies": {"companies": []}}


class FakeChannel:
    def __init__(self):
        self.cards, self.notes = [], []

    def available(self, user):
        return True

    def send_card(self, user, card):
        self.cards.append((user["id"], card))
        return {"n": len(self.cards)}

    def notify(self, user, text):
        self.notes.append((user["id"], text))

    def mark(self, user, ref, label):
        pass


def titles(store, uid):
    return sorted(a["title"] for a in store.files[(uid, "applications")])


def test_each_site_is_asked_once_and_each_user_gets_their_own_matches(user, berlin_user, fake_site, monkeypatch):
    tg = FakeChannel()
    monkeypatch.setitem(channels.CHANNELS, "telegram", tg)
    store = MemoryStore([user, berlin_user])
    engine_run.run(store, now=NOW)
    # the shared board once for both users, the Serbian board once for the Serbian user only
    assert len(fake_site) == 2 and fake_site[1]["countries"] == ["Serbia"]
    assert sorted(fake_site[0]["countries"]) == ["Germany", "Serbia"]
    # Serbia: remote-Europe and the Belgrade office; Berlin: only remote-Europe; nobody: US-only or developer jobs
    assert titles(store, "u1") == ["QA Automation Engineer", "Senior QA Engineer"]
    assert titles(store, "u2") == ["Senior QA Engineer"]
    # each in their own language, buttons carry the posting id
    sent = {uid: card for uid, card in tg.cards}
    assert "Ocena poklapanja" in sent["u1"].html and "Match:" in sent["u2"].html
    assert sent["u2"].actions == [("approve", "✅ Approve"), ("skip", "❌ Skip")]
    assert store.run["state"] == "done" and store.run["sent"] == 3 and store.run["users"] == 2
    assert len(store.added) == 3  # each posting reached the site as soon as its message went out
    app = store.files[("u2", "applications")][0]
    assert app["status"] == engine_run.PENDING and app["refs"] == {"telegram": {"n": len(tg.cards)}}


def test_a_seen_posting_is_not_sent_twice(user, fake_site, monkeypatch):
    tg = FakeChannel()
    monkeypatch.setitem(channels.CHANNELS, "telegram", tg)
    store = MemoryStore([user])
    engine_run.run(store, now=NOW)
    first = len(tg.cards)
    engine_run.run(store, now=NOW.replace(hour=13))  # sites are due again two hours later
    assert first == 2 and len(tg.cards) == 2


def test_outside_active_hours_nothing_is_fetched_unless_forced(user, fake_site, monkeypatch):
    monkeypatch.setitem(channels.CHANNELS, "telegram", FakeChannel())
    night = NOW.replace(hour=1)  # 02:00 in Belgrade
    quiet = MemoryStore([user])
    engine_run.run(quiet, now=night)
    assert fake_site == [] and not hasattr(quiet, "run")  # nothing fetched, nothing reported
    engine_run.run(MemoryStore([user]), now=night, force=True)
    assert len(fake_site) == 2


def test_dry_run_saves_nothing(user, fake_site, monkeypatch):
    monkeypatch.setitem(channels.CHANNELS, "telegram", FakeChannel())
    store = MemoryStore([user])
    engine_run.run(store, now=NOW, dry_run=True)
    assert store.files == {} and store.glob == {}


def test_a_user_without_channels_still_gets_postings_on_the_dashboard(user, fake_site, monkeypatch):
    monkeypatch.setitem(channels.CHANNELS, "telegram", type("Off", (FakeChannel,), {"available": lambda s, u: False})())
    store = MemoryStore([{**user, "channels": {}}])
    engine_run.run(store, now=NOW)
    assert len(store.files[("u1", "applications")]) == 2
    assert all(a["refs"] == {} for a in store.files[("u1", "applications")])


def test_the_name_is_written_only_in_brand_json():
    """Renaming the product must be a one-file change."""
    offenders = [str(p.relative_to(ROOT)) for p in list((ROOT / "engine").rglob("*.py")) + list((ROOT / "site").glob("*.html"))
                                                   + list((ROOT / "site").glob("*.js"))
                 if name().lower() in p.read_text().lower()]
    assert offenders == []


def test_users_in_different_fields_get_different_postings(user, fake_site, monkeypatch):
    monkeypatch.setitem(channels.CHANNELS, "telegram", FakeChannel())
    backend = {**user, "id": "u3", "searches": [{"id": "be", "name": "Backend", "family": "backend", "specializations": [],
                                                  "seniority": ["senior"], "employment_types": [], "locations": ["remote"]}]}
    store = MemoryStore([user, backend])
    engine_run.run(store, now=NOW)
    assert titles(store, "u3") == ["Senior Backend Developer"]
    assert "Senior Backend Developer" not in titles(store, "u1")


def test_a_typed_place_brings_jobs_from_that_town(user, fake_site, monkeypatch):
    monkeypatch.setitem(channels.CHANNELS, "telegram", FakeChannel())
    POSTINGS.append(job("QA Tester", "Sombor (hibrid)", ["Sombor"], remote=False))
    POSTINGS.append(job("Manual QA Engineer", "Šabac", ["Šabac"], remote=False))
    try:
        town = {**user, "searches": [{**user["searches"][0], "locations": ["place:Sombor", "place:Sabac"]}]}
        store = MemoryStore([town])
        engine_run.run(store, now=NOW)
        assert titles(store, "u1") == ["Manual QA Engineer", "QA Tester"]  # written with or without diacritics
    finally:
        del POSTINGS[-2:]


def test_the_public_github_log_never_names_a_site(user, fake_site, monkeypatch, capsys):
    monkeypatch.setitem(channels.CHANNELS, "telegram", FakeChannel())
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    engine_run.run(MemoryStore([user]), now=NOW)
    log = capsys.readouterr().out
    assert "[site 1] fetched" in log
    assert "fake" not in log.lower() and "rsonly" not in log.lower() and "board" not in log.lower()


def test_search_everything_answers_from_the_archive_best_first_and_the_rest_follow(user, berlin_user, fake_site, monkeypatch):
    from datetime import timedelta
    from engine import liveness
    tg = FakeChannel()
    monkeypatch.setitem(channels.CHANNELS, "telegram", tg)
    store = MemoryStore([berlin_user])
    engine_run.run(store, now=NOW)
    assert len(store.pool) == 4  # every posting found is kept, matching anyone or not
    # a week later a new user asks for everything; no site is visited
    later = NOW + timedelta(days=7)
    store._users.append(user)
    store.requests = ["u1"]
    monkeypatch.setattr(store, "search_all_requests", lambda: {"users": list(store.requests), "send": 1, "days": 45})
    monkeypatch.setattr(liveness, "still_open", lambda *a: True)
    asked = len(fake_site)
    engine_run.run(store, now=later, only_search_all=True)
    assert len(fake_site) == asked
    assert [c for uid, c in tg.cards if uid == "u1"].__len__() == 1
    result = store.updates[-1][2]
    assert store.updates[-1][:2] == ("u1", "done")
    assert {k: result[k] for k in ("found", "days", "sent", "waiting", "gone")} == {"found": 2, "days": 45, "sent": 1, "waiting": 1, "gone": 0}
    # what the search saw is kept with the result, so "nothing found" can be explained later
    assert result["diag"]["archive"] == 4 and result["diag"]["new"] == 2 and result["diag"]["no_match"] == 2
    assert result["diag"]["searches"][0]["family"] == "qa" and "English" in result["diag"]["languages"]
    assert any(uid == "u1" and "45" in text and "1" in text for uid, text in tg.notes)
    # the one left waits in the queue despite its age, and goes with the next regular search
    queue = store.files[("u1", "queue")]
    assert len(queue) == 1 and queue[0]["archive"]
    monkeypatch.setattr(liveness, "still_open", lambda *a: False)  # ...unless it was taken down meanwhile
    engine_run.run(store, now=later + timedelta(hours=3))
    assert len([c for uid, c in tg.cards if uid == "u1"]) == 1
    assert store.files[("u1", "queue")] == []


def test_a_newcomer_in_a_new_field_gets_their_terms_asked_before_the_archive_is_searched(user, berlin_user, fake_site, monkeypatch):
    """The archive holds what the sites gave for the others' searches; a site asked by search terms is asked once
    more, only for the newcomer's terms nobody else searches, and what it gives is matched right away."""
    from engine import liveness
    from engine.models import Job
    tg = FakeChannel()
    monkeypatch.setitem(channels.CHANNELS, "telegram", tg)
    monkeypatch.setattr(liveness, "still_open", lambda *a: True)
    asked = []
    ml = Job(source="byterms", url="https://example.com/ml-1", title="Senior Machine Learning Engineer", company="Acme",
             location="Remote", regions=["Worldwide"], remote=True, posted_at=NOW, description_text="Python, PyTorch")
    by_terms = type("M", (), {"fetch": staticmethod(lambda src, ctx: (asked.append(ctx["terms"]), [ml])[1])})
    monkeypatch.setitem(engine_run.COLLECTORS, "byterms", by_terms)
    monkeypatch.setattr(engine_run, "shared_config", lambda store=None: shared(
        {"sources": fake_sources()["sources"] + [{"id": "byterms", "name": "Board by terms", "min_interval_hours": 2, "by_terms": True}]}))
    newcomer = {**user, "id": "u9", "searches": [{**user["searches"][0], "family": "ai", "specializations": ["ml"]}]}
    store = MemoryStore([berlin_user, newcomer])
    monkeypatch.setattr(store, "search_all_requests", lambda: {"users": ["u9"], "send": 5, "days": 45})
    before = len(fake_site)
    engine_run.run(store, now=NOW, only_search_all=True)
    assert len(fake_site) == before  # sites read the same for everyone aren't visited: their postings are in the archive
    taxonomy = shared(fake_sources())["taxonomy"]
    others = set(engine_run.search_terms([engine_run.UserRun(berlin_user, store, NOW, shared(fake_sources()))], taxonomy))
    assert len(asked) == 1 and asked[0] and not set(asked[0]) & others
    assert store.updates[-1][2]["found"] == 1 and len([c for uid, c in tg.cards if uid == "u9"]) == 1
    # once they've had a regular search, a later "search everything" asks no site at all
    store.files[("u9", "state")] = {"last_run": NOW.isoformat()}
    engine_run.run(store, now=NOW, only_search_all=True)
    assert len(asked) == 1


def test_text_read_wrongly_upstream_is_put_right():
    from engine.textutil import fix_mojibake
    from engine.models import Job
    assert fix_mojibake("ML Engineer \u00e2\u0080\u0093 vLLM") == "ML Engineer \u2013 vLLM"
    assert fix_mojibake("Caf\u00c3\u00a9") == "Caf\u00e9"
    assert fix_mojibake("Inženjer – Beograd") == "Inženjer – Beograd"  # proper text is left alone
    assert Job(source="x", url="u", title="A \u00e2\u0080\u0093 B", company="c").title == "A \u2013 B"


def test_a_sent_card_keeps_its_text_so_the_site_can_send_it_again(monkeypatch):
    from engine.cards import Card
    from engine.channels import telegram
    monkeypatch.setattr(telegram, "_call", lambda method, body: {"ok": True, "result": {"message_id": 7}})
    ref = telegram.send_card({"channels": {"telegram": {"chat_id": 5}}}, Card(key="j1", html="<b>QA</b>", url="u"))
    assert ref == {"chat_id": 5, "message_id": 7, "html": "<b>QA</b>"}


def test_search_everything_looks_again_at_postings_left_out_for_a_condition(user, fake_site, monkeypatch):
    """Left out for a language the person didn't list; once they add it, "search everything" brings it."""
    from engine import liveness
    from engine.models import Job
    tg = FakeChannel()
    monkeypatch.setitem(channels.CHANNELS, "telegram", tg)
    monkeypatch.setattr(liveness, "still_open", lambda *a: True)
    job = Job(source="fake", url="https://example.com/qa-en", title="Senior QA Engineer", company="Acme", location="Remote",
              regions=["Europe"], remote=True, posted_at=NOW,
              description_text="Manual and automated testing. Fluent English is required.")
    nobody = {**user, "profile": {**(user.get("profile") or {}), "languages": [{"name": "Serbian", "level": "native"}]}}
    store = MemoryStore([nobody])
    store.pool = {job.id: job.to_dict()}
    monkeypatch.setattr(store, "load_pool", lambda: list(store.pool.values()), raising=False)
    monkeypatch.setattr(store, "search_all_requests", lambda: {"users": ["u1"], "send": 5, "days": 45})
    store.files[("u1", "state")] = {"last_run": NOW.isoformat()}
    engine_run.run(store, now=NOW, only_search_all=True)
    assert store.files[("u1", "seen")][job.id]["status"].startswith("dropped:")
    assert not tg.cards
    store._users[0] = {**nobody, "profile": {**nobody["profile"], "languages": [{"name": "Serbian", "level": "native"},
                                                                          {"name": "English", "level": "advanced"}]}}
    engine_run.run(store, now=NOW, only_search_all=True)
    assert store.files[("u1", "seen")][job.id]["status"] == "sent" and len(tg.cards) == 1
    assert store.updates[-1][2]["diag"]["rechecked"] == 1


def test_no_languages_listed_means_not_set_a_required_language_only_warns(user):
    from engine import geo, requirements
    from engine.models import Job
    from engine.store import CONFIG, load_json
    catalog = load_json(CONFIG / "languages.json", {})["languages"]
    job = Job(source="x", url="u", title="QA Engineer", company="Acme", description_text="Fluent English is required.")
    ok = geo.ok_places("RS")
    drop, warn = requirements.evaluate(job, {"languages": []}, catalog, {}, ok)
    assert not drop and [w.value for w in warn] == ["English"]
    # once languages are listed, one that's missing drops as before (unless the person chose "warn")
    drop, _ = requirements.evaluate(job, {"languages": [{"name": "Serbian", "level": "native"}]}, catalog, {}, ok)
    assert [d.value for d in drop] == ["English"]
    drop, _ = requirements.evaluate(job, {"languages": [{"name": "English", "level": "advanced"}]}, catalog, {}, ok)
    assert not drop


def test_search_everything_note_counts_what_was_left_out_at_the_last_moment(user, berlin_user, fake_site, monkeypatch):
    """Found 2, one taken down before sending: the note says 1 sent and 1 left out, and no "other 0 come later"."""
    from datetime import timedelta
    from engine import liveness
    tg = FakeChannel()
    monkeypatch.setitem(channels.CHANNELS, "telegram", tg)
    store = MemoryStore([berlin_user])
    engine_run.run(store, now=NOW)
    store._users.append(user)
    monkeypatch.setattr(store, "search_all_requests", lambda: {"users": ["u1"], "send": 5, "days": 45})
    calls = []
    monkeypatch.setattr(liveness, "still_open", lambda *a: (calls.append(1), len(calls) > 1)[1])  # the first is gone
    engine_run.run(store, now=NOW + timedelta(days=7), only_search_all=True)
    result = store.updates[-1][2]
    assert (result["found"], result["sent"], result["waiting"], result["gone"]) == (2, 1, 0, 1)
    note = [text for uid, text in tg.notes if uid == "u1"][-1]
    assert "1 sent now" in note or "1 šaljem sada" in note
    assert "Left out just before sending: 1" in note or "Izostavljeno pred samo slanje: 1" in note
    assert "other 0" not in note and "Ostalih 0" not in note


def test_the_european_union_is_not_europe_for_a_country_outside_it():
    from engine import geo, requirements
    from engine.models import Job
    from engine.store import CONFIG, load_json
    catalog = load_json(CONFIG / "languages.json", {})["languages"]
    english = {"languages": [{"name": "English", "level": "advanced"}]}
    eu_only = Job(source="x", url="u", title="QA", company="c", description_text="Candidates must be based in the European Union.")
    drop, _ = requirements.evaluate(eu_only, english, catalog, {}, geo.ok_places("RS"))
    assert [d.kind for d in drop] == ["residency"]
    assert not requirements.evaluate(eu_only, english, catalog, {}, geo.ok_places("HR"))[0]  # an EU member is fine
    zone = Job(source="x", url="u", title="QA", company="c", description_text="You must be located in European time zones.")
    assert not requirements.evaluate(zone, english, catalog, {}, geo.ok_places("RS"))[0]


def test_a_broken_site_logs_its_http_status_but_not_its_address():
    import urllib.error
    from engine.run import error_label
    assert error_label(urllib.error.HTTPError("https://example.com/x?token=1", 502, "Bad Gateway", {}, None)) == "HTTPError 502"
    assert error_label(urllib.error.URLError("example.com unreachable")) == "URLError"
    assert error_label(ValueError("https://example.com")) == "ValueError"


def test_only_the_admin_hears_once_that_a_site_is_down_and_once_that_it_works_again(user, berlin_user, fake_site,
                                                                                       monkeypatch):
    import urllib.error
    from datetime import timedelta
    tg = FakeChannel()
    monkeypatch.setitem(channels.CHANNELS, "telegram", tg)
    broken = {"on": True}

    def fetch(src, ctx):
        if broken["on"]:
            raise urllib.error.HTTPError("https://fake.example/jobs", 502, "Bad Gateway", {}, None)
        return []
    monkeypatch.setitem(engine_run.COLLECTORS, "fake", type("M", (), {"fetch": staticmethod(fetch)}))
    store = MemoryStore([{**user, "role": "admin"}, berlin_user])
    notes = lambda: [text for uid, text in tg.notes if "Fake board" in text]
    for i in range(engine_run.SITE_DOWN_AFTER - 1):  # a failure or two: often passes by itself, nobody is told
        engine_run.run(store, now=NOW + timedelta(hours=2 * i), force=True)
    assert notes() == []
    assert [(f["name"], f["error"], f["count"]) for f in store.run["failing"]] == [
        ("Fake board", "HTTPError 502", engine_run.SITE_DOWN_AFTER - 1)]  # the admin page shows it already
    for i in range(engine_run.SITE_DOWN_AFTER - 1, engine_run.SITE_DOWN_AFTER + 2):  # down: told once, not every run
        engine_run.run(store, now=NOW + timedelta(hours=2 * i), force=True)
    assert notes() == ["⚠️ Fake board ne radi od 05.11. 11:00 (HTTPError 502, 3 puta zaredom). "
                       "Ostali sajtovi se pretražuju normalno."]
    assert {uid for uid, text in tg.notes if "Fake board" in text} == {"u1"}  # the admin only, not the other user
    broken["on"] = False
    engine_run.run(store, now=NOW + timedelta(hours=20), force=True)
    engine_run.run(store, now=NOW + timedelta(hours=22), force=True)
    assert notes()[1:] == ["✅ Fake board ponovo radi (nije radio od 05.11. 11:00)."]
    assert store.run["failing"] == []


def broken_fake_board(monkeypatch, broken):
    import urllib.error

    def fetch(src, ctx):
        if broken["on"]:
            raise urllib.error.HTTPError("https://fake.example/jobs", 502, "Bad Gateway", {}, None)
        return []
    monkeypatch.setitem(engine_run.COLLECTORS, "fake", type("M", (), {"fetch": staticmethod(fetch)}))


def test_a_site_alert_that_cannot_be_sent_neither_stops_the_run_nor_gets_lost(user, fake_site, monkeypatch):
    import urllib.error
    from datetime import timedelta

    class Down(FakeChannel):
        def notify(self, user, text):
            raise urllib.error.URLError("telegram unreachable")
    tg = Down()
    monkeypatch.setitem(channels.CHANNELS, "telegram", tg)
    broken_fake_board(monkeypatch, {"on": True})
    store = MemoryStore([{**user, "role": "admin"}])
    for i in range(engine_run.SITE_DOWN_AFTER):
        engine_run.run(store, now=NOW + timedelta(hours=2 * i), force=True)
    assert store.run["state"] == "done"  # the state was saved and the run reported as usual
    assert store.glob["site_errors"]["fake"]["count"] == engine_run.SITE_DOWN_AFTER
    assert not store.glob["site_errors"]["fake"].get("alerted")  # nobody got it: it is tried again
    ok = FakeChannel()
    monkeypatch.setitem(channels.CHANNELS, "telegram", ok)
    engine_run.run(store, now=NOW + timedelta(hours=8), force=True)
    assert len([t for _, t in ok.notes if "Fake board" in t]) == 1 and store.glob["site_errors"]["fake"]["alerted"]


def test_a_site_nobody_visits_any_more_is_not_failing_for_ever(user, fake_site, monkeypatch):
    from datetime import timedelta
    monkeypatch.setitem(channels.CHANNELS, "telegram", FakeChannel())
    broken_fake_board(monkeypatch, {"on": True})
    store = MemoryStore([{**user, "role": "admin"}])
    engine_run.run(store, now=NOW, force=True)
    assert [f["id"] for f in store.run["failing"]] == ["fake"]
    store._users[0]["sources_enabled"] = {"fake": False}  # the admin switches it off after the alert
    engine_run.run(store, now=NOW + timedelta(hours=2), force=True)
    assert store.run["failing"] == []


def test_the_alert_time_is_in_the_admins_own_zone(user, fake_site, monkeypatch):
    from datetime import timedelta
    tg = FakeChannel()
    monkeypatch.setitem(channels.CHANNELS, "telegram", tg)
    broken_fake_board(monkeypatch, {"on": True})
    store = MemoryStore([{**user, "role": "admin", "country": "GB", "language": "en"}])  # no zone set: their country's
    for i in range(engine_run.SITE_DOWN_AFTER):
        engine_run.run(store, now=NOW + timedelta(hours=2 * i), force=True)
    assert [t for _, t in tg.notes if "Fake board" in t] == [
        "⚠️ Fake board has not been working since 05.11. 10:00 (HTTPError 502, 3 times in a row). "
        "The other sites are searched as usual."]  # 10:00 in London, 11:00 in Belgrade


def test_only_an_http_error_shows_a_status():
    import xml.etree.ElementTree as ET
    try:
        ET.fromstring("<html><p></html>")
    except ET.ParseError as e:
        assert engine_run.error_label(e) == "ParseError"  # not "ParseError 7", which looks like a status


def admin_unreachable_while_it_recovers(user, monkeypatch, failures_after):
    """Down (the admin is told), works again while the admin can't be reached, then fails `failures_after` times,
    then works again with the admin back. Returns the notes about the site after the first one."""
    from datetime import timedelta
    tg = FakeChannel()
    monkeypatch.setitem(channels.CHANNELS, "telegram", tg)
    broken = {"on": True}
    broken_fake_board(monkeypatch, broken)
    store = MemoryStore([{**user, "role": "admin"}])
    hour = iter(range(0, 100, 2))
    run = lambda: engine_run.run(store, now=NOW + timedelta(hours=next(hour)), force=True)
    for _ in range(engine_run.SITE_DOWN_AFTER):
        run()  # down: the admin is told
    monkeypatch.setitem(channels.CHANNELS, "telegram", type("Off", (FakeChannel,), {"available": lambda s, u: False})())
    broken["on"] = False
    run()  # works again, but the admin can't be reached: the note waits
    broken["on"] = True
    for _ in range(failures_after):
        run()
    monkeypatch.setitem(channels.CHANNELS, "telegram", tg)
    run()  # still down, admin back
    broken["on"] = False
    run()  # works again, admin back
    return [t for _, t in tg.notes if "Fake board" in t][1:]


@pytest.mark.parametrize("failures_after", [1, engine_run.SITE_DOWN_AFTER])
def test_a_failure_before_works_again_went_out_is_the_same_outage(user, fake_site, monkeypatch, failures_after):
    # neither a stale "works again" while it is down, nor a second "down", nor silence once it really works
    assert admin_unreachable_while_it_recovers(user, monkeypatch, failures_after) == [
        "✅ Fake board ponovo radi (nije radio od 05.11. 11:00)."]
