"""F3 after review: the copy guard sees what a reader sees (format characters and compatibility forms), covers
source titles, does not let a claim that quotes the post exempt the other fields, ignores a name plus one small word
on posts of more than 5 words, repairs a query by deletion first, and pins the validator to the leader's rule."""
import json

import pytest

from outvoted_mocks import mock_search, mock_vote, rss
from test_f3 import JACK_CLAIM, JACK_TEXT, NEWS, mod, run_jack, x_post

ZW, SHY, WJ, VS16 = chr(0x200B), chr(0xAD), chr(0x2060), chr(0xFE0F)
JACK = {"author": "jack", "text": JACK_TEXT, "has_media": False, "truncated": False, "day": ""}
EV = [{"id": "N1", "title": "T", "outlet": "O", "url": "https://news.google.com/rss/articles/a", "line": "[N1] T"}]
SOURCE = {k: EV[0][k] for k in ("id", "title", "outlet", "url")}


def fullwidth(s):
    return "".join(chr(ord(ch) + 0xFEE0) if "a" <= ch <= "z" else ch for ch in s)


def post(author, text):
    return {"author": author, "text": text, "has_media": False, "truncated": False, "day": ""}


def lead(m, p, claim, query, summary="True", reasoning="[N1] confirms it.", sources=None, verdict="TRUE"):
    return {"checkable": True, "author": p["author"], "text_hash": m._sha256(p["text"]), "lang": "en",
            "has_media": False, "truncated": False, "claim": claim, "query": query, "verdict": verdict,
            "confidence": "high", "summary": summary, "reasoning": reasoning,
            "sources": [SOURCE] if sources is None else sources, "evidence_count": 1}


def judged(m, p, claim, short, reasoning, ev=EV):
    return m._norm_judgement({"verdict": "TRUE", "short": short, "reasoning": reasoning, "evidence_ids": ["N1"]},
                             ev, p, claim)


# ---------------------------------------------------------------- review 1, finding 1: invisible characters

@pytest.mark.parametrize("hide", [lambda s: s.replace("up", "u" + ZW + "p"), lambda s: s.replace("up", "u" + SHY + "p"),
                                  lambda s: s.replace("up", "u" + WJ + "p"), lambda s: s.replace("up", "u" + VS16 + "p"),
                                  lambda s: s.replace("setting up my twttr", fullwidth("setting up my twttr"))])
def test_f3_invisible_or_fullwidth_copies_are_refused(c, hide):
    m = mod(c)
    for field, value in (("query", hide(JACK_TEXT)), ("summary", "True: The author wrote " + hide(JACK_TEXT)),
                         ("reasoning", f"[N1] The post reads: {hide(JACK_TEXT)}.")):
        bad = dict(lead(m, JACK, JACK_CLAIM, "Jack Dorsey first tweet"), **{field: value})
        assert m._lead_ok(bad, JACK, "", []) is False, field


def test_f3_an_invisible_character_cannot_hide_the_handle(c):
    m = mod(c)
    for hidden in ("@ja" + ZW + "ck", "@ja" + SHY + "ck", "@" + fullwidth("jack")):
        bad = lead(m, JACK, JACK_CLAIM, "Jack Dorsey first tweet", reasoning=f"[N1] Posted by {hidden}.")
        assert m._lead_ok(bad, JACK, "", []) is False, hidden


def test_f3_the_leader_removes_invisible_characters_and_folds_compatibility_forms(c):
    m = mod(c)
    j = judged(m, JACK, JACK_CLAIM, "Coverage dates the post" + SHY + " to 2006",
               "[N1] a" + ZW + "b " + fullwidth("first") + " tweet.")
    assert ZW not in j["reasoning"] and SHY not in j["summary"]
    assert j["reasoning"] == "[N1] ab first tweet." and j["summary"] == "True: Coverage dates the post to 2006"
    ext = m._norm_extract({"checkable": True, "claim": JACK_CLAIM + ZW, "query": "Jack" + ZW + " Dorsey" + SHY},
                          "", "jack")
    assert ext == {"claim": JACK_CLAIM, "query": "Jack Dorsey"}
    # what the leader returns, the validators accept
    assert m._lead_ok(lead(m, JACK, ext["claim"], ext["query"], j["summary"], j["reasoning"], j["sources"]),
                      JACK, "", [])


def test_f3_a_hidden_copy_is_repaired_by_the_leader(c):
    m = mod(c)
    hidden = JACK_TEXT.replace("up", "u" + ZW + "p")
    j = judged(m, JACK, JACK_CLAIM, "The author wrote " + hidden, f"[N1] The post reads: {hidden}. Posted by @ja{ZW}ck.")
    assert j["summary"] == "True" and "setting up my" not in j["reasoning"] and "@jack" not in j["reasoning"]
    ext = m._guard_query(m._norm_extract({"checkable": True, "claim": JACK_CLAIM, "query": hidden}, "", "jack"), JACK)
    assert "just" not in ext["query"] and "my" not in ext["query"].split()
    assert m._lead_ok(lead(m, JACK, ext["claim"], ext["query"], j["summary"], j["reasoning"], j["sources"]),
                      JACK, "", [])


# ---------------------------------------------------------------- review 1, finding 2: source titles

def test_f3_an_unfetched_source_title_that_repeats_the_post_is_refused(c, direct_vm, vote, capsys):
    check, agreed = run_jack(c, direct_vm, vote)
    assert agreed is True
    lead_ = direct_vm._captured_validators[-1][0]
    forged = {"id": "N2", "title": "just setting up my twttr", "outlet": "CNBC",
              "url": "https://news.google.com/rss/articles/forged"}
    capsys.readouterr()
    assert vote(dict(lead_, sources=lead_["sources"] + [forged], evidence_count=2)) is False
    assert capsys.readouterr().out.strip() == "VJ2:MISMATCH:0"


QUOTED_TITLE = "Jack Dorsey's first tweet 'just setting up my twttr' sells for $2.9 million"
QUOTING = rss(("Jack Dorsey's first tweet 'just setting up my twttr' sells for $2.9 million",
               "https://news.google.com/rss/articles/q1", "CNBC", "https://www.cnbc.com"))


def test_f3_a_headline_that_quotes_the_post_is_stored_elided_and_accepted(c, direct_vm, vote, capsys):
    direct_vm.mock_web(r"publish\.x\.com/oembed", x_post())
    mock_search(direct_vm, news=QUOTING)
    direct_vm.mock_llm(r"You prepare a fact-check", json.dumps(
        {"checkable": True, "forecast": False, "claim": JACK_CLAIM, "query": "Jack Dorsey first tweet"}))
    direct_vm.mock_llm(r'"short": "\.\.\."', json.dumps({
        "verdict": "TRUE", "confidence": "high", "short": "Coverage dates the author's first post to 21 March 2006",
        "reasoning": "[N1] covers the first post.", "evidence_ids": ["N1"]}))
    check = c.get_check(c.check_post("https://x.com/jack/status/20", [], False))
    assert check["sources"][0]["title"] == "Jack Dorsey's first tweet ... sells for $2.9 million"
    lead_ = direct_vm._captured_validators[-1][0]
    direct_vm.clear_mocks()  # this validator fetched the headline too
    direct_vm.mock_web(r"publish\.x\.com/oembed", x_post())
    mock_search(direct_vm, news=QUOTING)
    mock_vote(direct_vm, "TRUE")
    capsys.readouterr()
    assert vote(lead_) is True
    assert capsys.readouterr().out.strip() == "VJ2:TRUE:1"
    direct_vm.clear_mocks()  # C-05: a validator whose search answered without the leader's only source refuses
    direct_vm.mock_web(r"publish\.x\.com/oembed", x_post())
    mock_search(direct_vm, news=NEWS)
    mock_vote(direct_vm, "TRUE")
    assert vote(lead_) is False
    assert capsys.readouterr().out.strip() == "VJ2:MISMATCH:0"
    direct_vm.clear_mocks()
    direct_vm.mock_web(r"publish\.x\.com/oembed", x_post())
    mock_search(direct_vm, news=QUOTING)
    mock_vote(direct_vm, "TRUE")
    capsys.readouterr()  # fetched by this validator: the stored title must be its own headline, guarded
    assert vote(dict(lead_, sources=[dict(lead_["sources"][0], title=QUOTED_TITLE)])) is False
    assert capsys.readouterr().out.strip() == "VJ2:MISMATCH:0"
    assert vote(dict(lead_, sources=[dict(lead_["sources"][0], title="Jack Dorsey's first tweet sells")])) is False
    assert capsys.readouterr().out.strip() == "VJ2:MISMATCH:0"


def test_f3_a_wikipedia_title_keeps_its_prefix_when_elided(c):
    m = mod(c)
    p = post("wiki", "Example Article Title Words Here")
    ev = [{"id": "W1", "title": "Wikipedia: Example Article Title Words Here", "outlet": "Wikipedia",
           "url": "https://en.wikipedia.org/wiki/Example", "line": "[W1] x"}]
    claim = "On 1 May 2024, the author published something."
    j = m._norm_judgement({"verdict": "TRUE", "short": "", "reasoning": "[W1] ok.", "evidence_ids": ["W1"]},
                          ev, p, claim)
    assert j["sources"][0]["title"] == "Wikipedia: ..."
    assert m._lead_ok(lead(m, p, claim, "something", "True", "[W1] ok.", j["sources"]), p, "", [])


# ---------------------------------------------------------------- review 1, finding 3: pins

NASA = post("nasa", "NASA Perseverance rover landed today")
NASA_CLAIM = "On 18 February 2021, the Perseverance rover landed on Mars."


def test_pin_a_query_whose_only_new_word_is_the_handle_is_kept_and_accepted(c):
    m = mod(c)
    ext = m._guard_query({"claim": NASA_CLAIM, "query": "NASA Perseverance rover landed Mars"}, NASA)
    assert ext["query"] == "NASA Perseverance rover landed Mars"
    assert m._lead_ok(lead(m, NASA, NASA_CLAIM, ext["query"]), NASA, "", [])


def test_pin_the_handle_is_not_allowed_in_the_short_or_the_reasoning(c):
    m = mod(c)
    copy = "NASA Perseverance rover landed on Mars"
    assert not m._lead_ok(lead(m, NASA, NASA_CLAIM, "Perseverance Mars", "True: " + copy), NASA, "", [])
    assert not m._lead_ok(lead(m, NASA, NASA_CLAIM, "Perseverance Mars", reasoning=f"[N1] {copy}."), NASA, "", [])


def test_pin_a_short_that_opens_with_the_copy_is_refused(c):
    m = mod(c)
    assert not m._lead_ok(lead(m, JACK, JACK_CLAIM, "jack twttr 2006", "True: just setting up my"), JACK, "", [])
    assert not m._lead_ok(lead(m, JACK, JACK_CLAIM, "jack twttr 2006", "False: just setting up my", verdict="FALSE"),
                          JACK, "", [])


# ---------------------------------------------------------------- review 2, finding 1: a claim that quotes the post

QUOTE_CLAIM = "Jack Dorsey's first post on 21 March 2006 read just setting up my twttr."


def test_copy_guard_a_claim_quoting_the_post_does_not_exempt_other_fields(c):
    m = mod(c)
    bad = lead(m, JACK, QUOTE_CLAIM, "just setting up my twttr", "True: The first post read just setting up my twttr",
               "[N1] reports the author's first post read just setting up my twttr.")
    assert m._post_guard_ok(bad, JACK) is False
    j = judged(m, JACK, QUOTE_CLAIM, "The first post read just setting up my twttr",
               "[N1] reports the author's first post read just setting up my twttr.")
    assert j["summary"] == "True" and "setting up my" not in j["reasoning"]
    ext = m._guard_query({"claim": QUOTE_CLAIM, "query": "just setting up my twttr"}, JACK)
    assert not m._copied(ext["query"], m._post_runs(JACK_TEXT), frozenset())
    repaired = lead(m, JACK, QUOTE_CLAIM, ext["query"], j["summary"], j["reasoning"], j["sources"])
    assert m._claim_copies(QUOTE_CLAIM, JACK_TEXT) and not m._lead_ok(repaired, JACK, "", [])  # F4
    assert m._lead_ok(dict(repaired, claim=JACK_CLAIM), JACK, "", [])


def test_copy_guard_funding_claim_quoting_the_post_is_repaired(c):
    m = mod(c)
    p = post("elonmusk", "Am considering taking Tesla private at $420. Funding secured.")
    claim = "The author is am considering taking Tesla private at $420. Funding secured."
    g = m._post_runs(p["text"])
    ext = m._guard_query({"claim": claim, "query": "considering taking Tesla private at $420 Funding secured"}, p)
    j = judged(m, p, claim, "am considering taking Tesla private at $420. Funding secured",
               "[N1] am considering taking Tesla private at $420. Funding secured.")
    for s in (ext["query"], j["summary"], j["reasoning"]):
        assert not m._copied(s, g, frozenset()), s
    repaired = lead(m, p, claim, ext["query"], j["summary"], j["reasoning"], j["sources"])
    assert m._claim_copies(claim, p["text"]) and not m._lead_ok(repaired, p, "", [])  # F4: the claim copies
    honest = "On 7 August 2018, funding was secured to take Tesla private at $420 per share."  # stored live
    assert not m._claim_copies(honest, p["text"])


# ---------------------------------------------------------------- review 2, finding 2: ordinary overlap

EIFFEL = (post("x", "The Eiffel Tower is closed today"), "On 5 May 2024, the Eiffel Tower was closed.",
          "The Eiffel Tower is closed because of a staff strike",
          "[N1] reports The Eiffel Tower is closed for a staff strike on 5 May 2024.", "Eiffel Tower closed May 2024")
TOUR = (post("x", "Le Tour de France 2024 commence a Florence !"),
        "On 29 June 2024, the Tour de France 2024 started in Florence.",
        "Le Tour de France 2024 did start in Florence, Italy",
        "[N1] reports that Le Tour de France 2024 began in Florence on 29 June 2024.", "Le Tour de France 2024 Florence")


@pytest.mark.parametrize("case", [EIFFEL, TOUR])
def test_copy_guard_ignores_a_name_plus_one_small_word(c, case):
    m = mod(c)
    p, claim, short, reasoning, query = case
    j = judged(m, p, claim, short, reasoning)
    assert j["summary"] == "True: " + short and j["reasoning"] == reasoning
    assert m._guard_query({"claim": claim, "query": query}, p)["query"] == query


@pytest.mark.parametrize("p,claim,field", [
    (EIFFEL[0], EIFFEL[1], "the Eiffel Tower is closed today"),  # the whole post
    (TOUR[0], TOUR[1], "Tour de France 2024 commence a Florence"),
    (post("x", "Am considering taking Tesla private at $420. Funding secured."),
     "On 7 August 2018, the author had secured funding to take Tesla private at $420 per share.",
     "am considering taking Tesla private at"),
])
def test_copy_guard_still_fires_on_two_new_words_in_a_longer_post(c, p, claim, field):
    m = mod(c)
    assert m._copied(field, m._post_runs(p["text"]), m._guard_allowed(claim, m._post_runs(p["text"])))


def test_copy_guard_short_posts_still_fire_on_one_new_word(c):
    m = mod(c)
    g = m._post_runs(JACK_TEXT)
    assert m._copied("setting up my twttr", g, m._guard_allowed(JACK_CLAIM, g))


# ---------------------------------------------------------------- review 2, finding 3: query repair by deletion

def test_guard_query_keeps_the_leaders_own_names(c):
    m = mod(c)
    out = m._guard_query({"claim": JACK_CLAIM, "query": "Jack Dorsey first tweet just setting up my twttr"}, JACK)
    assert out["query"] == "Jack Dorsey first tweet setting up twttr"


def test_guard_query_falls_back_to_the_claim_when_nothing_is_left(c):
    m = mod(c)
    out = m._guard_query({"claim": JACK_CLAIM, "query": "just my"}, JACK)
    assert out["query"] == "just my"  # no copy: kept
    out = m._guard_query({"claim": JACK_CLAIM, "query": "just setting up my"}, JACK)
    assert out["query"] == "setting up"
    p = post("x", "alpha beta gamma delta")
    out = m._guard_query({"claim": "On 1 May 2024, something happened.", "query": "alpha beta gamma delta"}, p)
    assert out["query"] == "1 May 2024 something happened"


# ---------------------------------------------------------------- review 2, finding 4: POST_ROLE and POST_DAY

def test_post_role_defers_to_post_day(c, direct_vm, net, vote):
    m = mod(c)
    assert "account existed" in m.POST_ROLE and "account existed" in m.POST_DAY
    assert "a post shows only that its author posted it" not in m.POST_ROLE
    assert m.POST_ROLE.isascii() and chr(0x2014) not in m.POST_ROLE
    run_jack(c, direct_vm, vote)
    for p in net.prompts[1:]:
        assert m.POST_ROLE in p and m.POST_DAY in p


# ---------------------------------------------------------------- no honest rotation

def test_f3_honest_repairs_pass_the_validators_check_with_unicode_titles_and_quoting_claims(c):
    """Leader repairs (extraction, query, judgement, titles) against the validator's predicate, over a vocabulary
    with invisible characters, compatibility forms, case-folding traps, links, handles and Wikipedia titles."""
    import random
    m = mod(c)
    rng = random.Random(20261110)
    vocab = ("setting up my twttr just jack JACK Jac" + chr(0x212A) + " ja" + ZW + "ck u" + SHY + "p @jack @JACK"
             " @ja" + ZW + "ck x@jack.com @@jack (@jack) www.a.com http://b.c pic.x.com/z Stra" + chr(0xDF) + "e STRASSE"
             " Ma" + chr(0xF1) + "ana e" + chr(0x301) + " " + fullwidth("setting") + " " + fullwidth("up") + " ..."
             " ' \" , . [N1] [W1] the author a of Le Tour de France 2024 " + chr(0xFB01) + "rst " + chr(0x3164) + " "
             + "w" * 30).split()
    for _ in range(1500):
        text = " ".join(rng.choice(vocab) for _ in range(rng.randint(0, 30)))
        p = post("jack", text)
        words = text.split()

        def frag(n):
            if words and rng.random() < 0.7:
                i = rng.randrange(len(words))
                return " ".join(words[i:i + n])
            return " ".join(rng.choice(vocab) for _ in range(n))

        ev = [{"id": "N1", "title": frag(rng.randint(1, 40))[:140], "outlet": "O",
               "url": "https://news.google.com/rss/articles/a", "line": "[N1] T"},
              {"id": "W1", "title": ("Wikipedia: " + frag(rng.randint(1, 30)))[:130], "outlet": "Wikipedia",
               "url": "https://en.wikipedia.org/wiki/A", "line": "[W1] T"}]
        ext = m._norm_extract({"checkable": True, "claim": "the author " + frag(rng.randint(1, 60)) + " " + frag(4),
                               "query": frag(rng.randint(1, 12))}, "", "jack")
        if "error" in ext or m._claim_copies(ext["claim"], text):
            continue  # a claim that copies the post is never stored (F4)
        ext = m._guard_query(ext, p)
        j = m._norm_judgement({"verdict": "TRUE", "short": frag(rng.randint(1, 40)),
                               "reasoning": "[N1] [W1] " + frag(rng.randint(1, 200)), "evidence_ids": ["N1", "W1"]},
                              ev, p, ext["claim"])
        out = dict(lead(m, p, ext["claim"], ext["query"], j["summary"], j["reasoning"], j["sources"]), evidence_count=2)
        assert m._lead_ok(out, p, "", []), out
        # the validator's own view of a fetched item equals what the leader stored
        g = m._post_runs(text)
        allowed = m._guard_allowed(ext["claim"], g)
        for s, e in zip(j["sources"], ev):
            assert s["title"] == m._guard_title(e["id"], m._cited(e)[0], g, allowed)
