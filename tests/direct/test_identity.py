"""BN-03: the author comes from X, the post text is never stored, link forms, and X failures as data.
Plus the publish date: the Snowflake time of the id, else the day on X's date link (posts before November 2010),
and the sentence the judge and vote prompts add for a post with a known day (finding F2)."""
import hashlib
import json
import sys

import pytest

from outvoted_mocks import (POST_ID, POST_URL, mock_all, mock_extract, mock_judge, mock_post, mock_search, mock_vote,
                            mock_validator_side, oembed)

JACK_20 = {"status": 200, "body": json.dumps({
    # The real answer of publish.x.com for ANY handle + status/20: X resolves posts by id only.
    "url": "https://twitter.com/jack/status/20", "author_name": "jack", "author_url": "https://twitter.com/jack",
    "html": '<blockquote class="twitter-tweet" data-dnt="true"><p lang="en" dir="ltr">just setting up my twttr</p>'
            '&mdash; jack (@jack) <a href="https://twitter.com/jack/status/20?ref_src=twsrc%5Etfw">March 21, 2006</a></blockquote>'})}
JACK_20_URL = "https://x.com/jack/status/20"  # an id from before Snowflake: it carries no time
# Said in the judge and vote prompts for a claim from a post with a known publish day, never for a typed claim.
# Live, jack/20 came out FALSE: the panel reasoned that Twitter did not exist before its July 2006 public launch.
POST_DAY = ("The post itself, published on X (called Twitter until 2023) that day, shows that X and the author's "
            "account existed then, even if that was before X's public launch, so a claim that the author was posting "
            "or setting up their account that day is not misleading just because X was not yet public; the post's "
            "date alone does not show when that launch happened.")


# L-06: follows POST_DAY in the judge and vote prompts of a dated post.
POST_UTC = ("That day is a UTC date: where the event happened it may have been the day before or after, so a claim "
            "is not wrong only because its date differs by one day from the local date in the evidence.")


def x_answer(after, text="just setting up my twttr"):
    """X's oEmbed answer for status/20 with `after` as everything between the paragraph and </blockquote>."""
    return {"status": 200, "body": json.dumps({
        "url": "https://twitter.com/jack/status/20", "author_name": "jack", "author_url": "https://twitter.com/jack",
        "html": f'<blockquote class="twitter-tweet" data-dnt="true"><p lang="en" dir="ltr">{text}</p>{after}</blockquote>'})}


def date_link(text, href="https://twitter.com/jack/status/20?ref_src=twsrc%5Etfw"):
    return f'&mdash; jack (@jack) <a href="{href}">{text}</a>'


def contract_module(proxy):
    """The deployed contract's module, to call its pure helpers directly."""
    return sys.modules[type(object.__getattribute__(proxy, "_instance")).__module__]


def test_bn03_author_comes_from_x_not_from_the_pasted_link(c, direct_vm, net):
    direct_vm.mock_web(r"publish\.x\.com/oembed", JACK_20)
    mock_search(direct_vm)
    mock_extract(direct_vm, claim="Jack Dorsey posted that he was setting up his twttr account")
    direct_vm.mock_llm(r'"short": "\.\.\."', json.dumps({
        "verdict": "TRUE", "confidence": "high", "short": "it is the first post", "reasoning": "r [W1]", "evidence_ids": ["W1"]}))
    v = c.get_check(c.check_post("https://x.com/elonmusk/status/20", [], False))
    assert v["author"] == "jack"
    assert v["post_id"] == "20" and v["post_url"] == "https://x.com/i/status/20"
    # The handle in the pasted link is never sent anywhere: X is asked by id.
    assert net.urls[0] == "https://publish.x.com/oembed?omit_script=1&dnt=1&url=https%3A%2F%2Fx.com%2Fi%2Fstatus%2F20"
    assert not any("elonmusk" in u for u in net.urls) and not any("elonmusk" in p for p in net.prompts)


def test_bn03_leader_result_has_no_post_text(c, direct_vm, leader_out):
    text = "a very distinctive sentence about ETFs and the SEC"
    mock_post(direct_vm, "jack", text)
    mock_all(direct_vm)
    cid = c.check_post(POST_URL, [], False)
    out = leader_out()
    assert set(out) == {"checkable", "author", "text_hash", "lang", "has_media", "truncated", "claim", "query",
                        "verdict", "confidence", "summary", "reasoning", "sources", "evidence_count"}
    assert out["lang"] == "en"
    assert out["text_hash"] == hashlib.sha256(text.encode()).hexdigest()
    assert "distinctive" not in json.dumps(out)
    assert "distinctive" not in json.dumps(c.get_check(cid)) and "post_text" not in c.get_check(cid)


def test_bn03_typed_claims_store_only_the_cleaned_claim(c, direct_vm):
    mock_all(direct_vm)
    v = c.get_check(c.check_claim("  The SEC   approved\nthe SOL ETF yesterday ", [], False))
    assert v["claim"] == "The SEC approved the SOL ETF yesterday"
    assert (v["post_id"], v["post_url"], v["author"]) == ("", "", "")


@pytest.mark.parametrize("link", [
    f"https://x.com/i/status/{POST_ID}",
    f"https://x.com/i/web/status/{POST_ID}",
    f"https://mobile.twitter.com/Someone/status/{POST_ID}?s=20",
    f"https://mobile.x.com/someone/status/{POST_ID}",
    f"HTTPS://WWW.X.COM/Someone/status/{POST_ID}/photo/1",
    f"https://Twitter.com/someone/status/{POST_ID}#m",
    f"  https://x.com/someone/status/{POST_ID}  ",
])
def test_bn03_every_link_form_reaches_the_same_post(c, direct_vm, net, link):
    mock_post(direct_vm)
    mock_all(direct_vm)
    cid = c.check_post(link, [], False)
    assert c.get_check(cid)["post_id"] == POST_ID
    assert net.urls[0].endswith("url=https%3A%2F%2Fx.com%2Fi%2Fstatus%2F" + POST_ID)
    assert c.find_post(POST_URL)["id"] == cid


@pytest.mark.parametrize("link", [
    "https://x.com/jack", "https://example.com/jack/status/1", "http://x.com/jack/status/1",
    "https://x.com.evil.example/jack/status/1", "https://x.com/jack/likes/status/1",
    "https://x.com/this_handle_is_too_long/status/1", "https://x.com/i/status/abc",
])
def test_bn03_other_links_are_refused(c, direct_vm, link):
    with direct_vm.expect_revert("bad_url: "):
        c.check_post(link, [], False)
    with direct_vm.expect_revert("bad_url: "):
        c.find_post(link)


@pytest.mark.parametrize("status", [404, 403])
def test_bn03_a_missing_post_yields_post_unavailable(c, direct_vm, leader_out, status):
    direct_vm.mock_web(r"publish\.x\.com/oembed", {"status": status, "body": "<html>gone</html>"})
    with direct_vm.expect_revert("post_unavailable: That post is deleted, private or does not exist."):
        c.check_post(POST_URL, [], False)
    assert leader_out() == {"error": "post_unavailable"}
    assert c.stats()["checks"] == 0


@pytest.mark.parametrize("answer", [{"status": 429, "body": ""}, {"status": 503, "body": "busy"},
                                    {"status": 200, "body": "<html>not json</html>"}, None])
def test_bn03_x_trouble_yields_x_unavailable(c, direct_vm, leader_out, answer):
    if answer is not None:  # None: no answer at all, the fetch itself fails
        direct_vm.mock_web(r"publish\.x\.com/oembed", answer)
    with direct_vm.expect_revert("x_unavailable: "):
        c.check_post(POST_URL, [], False)
    assert leader_out() == {"error": "x_unavailable"}


def test_bn03_author_falls_back_to_the_attribution_line(c, direct_vm):
    # No author_url: the "(@handle)" after the paragraph names the author, not one quoted inside the post.
    mock_post(direct_vm, "jack", "thanks (@elonmusk) for nothing", author_url=False)
    mock_all(direct_vm)
    assert c.get_check(c.check_post(POST_URL, [], False))["author"] == "jack"


def test_bn03_the_fallback_author_is_the_handle_right_before_the_date(c, direct_vm):
    # X prints "&mdash; <display name> (@handle) <a ...>date</a>". A display name may itself contain
    # "(@someone)", so the author is the last "(@handle)" after the paragraph, not the first.
    html = ('<blockquote class="twitter-tweet"><p lang="en" dir="ltr">BREAKING: the SEC just approved the SOL ETF</p>'
            '&mdash; Elon (@elonmusk) fan (@mallory) <a href="https://twitter.com/mallory/status/1">November 8, 2026</a>'
            '</blockquote>')
    direct_vm.mock_web(r"publish\.x\.com/oembed", {"status": 200, "body": json.dumps({"html": html})})
    mock_all(direct_vm)
    assert c.get_check(c.check_post(POST_URL, [], False))["author"] == "mallory"


def test_bn03_a_model_written_claim_has_no_em_dash_and_no_link(c, direct_vm, vote):
    mock_post(direct_vm)
    mock_search(direct_vm)
    mock_extract(direct_vm, claim="The SEC approved a spot SOL ETF — on 3 November 2026, see https://x.example/a")
    mock_judge(direct_vm, "FALSE")
    v = c.get_check(c.check_post(POST_URL, [], False))
    assert v["claim"] == "The SEC approved a spot SOL ETF, on 3 November 2026, see"
    direct_vm.clear_mocks()
    mock_post(direct_vm)
    mock_search(direct_vm)
    mock_vote(direct_vm, "FALSE")
    assert vote() is True


def test_bn03_a_post_without_any_author_counts_as_unavailable(c, direct_vm):
    direct_vm.mock_web(r"publish\.x\.com/oembed", {"status": 200, "body": json.dumps({"html": "<p>text</p>"})})
    with direct_vm.expect_revert("post_unavailable: "):
        c.check_post(POST_URL, [], False)


def test_bn03_flags_come_from_the_oembed_answer(c, direct_vm):
    media = 'Look at this <a href="https://t.co/AbC">pic.twitter.com/AbC</a>'
    mock_post(direct_vm, "jack", media)
    mock_all(direct_vm)
    assert c.get_check(c.check_post(POST_URL, [], False))["flags"] == {"has_media": True, "truncated": False}

    direct_vm.clear_mocks()
    long_post = 'A very long thread start that X cut off here… <a href="https://t.co/xyz">https://t.co/xyz</a>'
    mock_post(direct_vm, "jack", long_post)
    mock_all(direct_vm)
    v = c.get_check(c.check_post("https://x.com/jack/status/1853000000000000001", [], False))
    assert v["flags"] == {"has_media": True, "truncated": True}
    assert v["lang"] == "en"


def test_bn03_extraction_prompt_asks_for_a_neutral_restatement(c, direct_vm, net):
    mock_post(direct_vm)
    mock_all(direct_vm)
    c.check_post(POST_URL, [], False)
    prompt = net.prompt("You prepare a fact-check")
    assert "Do not quote the post word for word" in prompt
    assert ('Call the post\'s author "the author" and never name or tag them, even when the claim is about them, '
            "unless the post's own text names that person.") in prompt
    assert "unless the claim is about that person" not in prompt
    assert "The post is by the X account @jack (the author) and was published 2024-11-03" in prompt
    assert "published 2024-11-03" in prompt  # the Snowflake id carries the posting time


def test_bn03_validators_require_the_same_author_and_text(c, direct_vm, vote, capsys):
    mock_post(direct_vm, "jack", "SEC approved the SOL ETF")
    mock_all(direct_vm)
    c.check_post(POST_URL, [], False)
    for author, text in (("jack", "SEC approved the SOL ETF (edited)"), ("someoneelse", "SEC approved the SOL ETF")):
        direct_vm.clear_mocks()
        mock_post(direct_vm, author, text)
        mock_search(direct_vm)
        mock_vote(direct_vm, "FALSE")
        capsys.readouterr()
        assert vote() is False
        assert capsys.readouterr().out.strip() == "VJ2:MISMATCH:0"
    direct_vm.clear_mocks()
    direct_vm.mock_web(r"publish\.x\.com/oembed", oembed("jack", "SEC approved the SOL ETF"))
    mock_search(direct_vm)
    mock_vote(direct_vm, "FALSE")
    assert vote() is True


# ---------------------------------------------------------------- the publish date


@pytest.mark.parametrize("after,day", [
    (date_link("March 21, 2006"), "2006-03-21"),
    (date_link("december 1, 2009"), "2009-12-01"),
    (date_link("Smarch 21, 2006"), ""),  # not a month
    (date_link("February 30, 2006"), ""),  # not a real day
    (date_link("March 21, 1906"), ""),  # before X existed
    (date_link("March 2006"), ""),
    (date_link("21/03/2006"), ""),
    (date_link(""), ""),
    ("&mdash; jack (@jack)", ""),  # no date link at all
    # The last date link after the paragraph is the publish date.
    ('&mdash; jack (@jack) <a href="https://twitter.com/someone">January 2, 2007</a> '
     '<a href="https://twitter.com/jack/status/20?ref_src=twsrc%5Etfw">March 21, 2006</a>', "2006-03-21"),
    # A display name is text: a date-shaped one, or one holding markup (X escapes it), is never the date link.
    ('&mdash; May 5, 2008 (@jack) <a href="https://twitter.com/jack/status/20?ref_src=twsrc%5Etfw">March 21, 2006</a>',
     "2006-03-21"),
    ("&mdash; &lt;a href=&quot;https://x.com&quot;&gt;May 5, 2008&lt;/a&gt; (@jack)", ""),
], ids=["x-format", "lowercase", "no-month", "no-such-day", "before-x", "no-day", "numeric", "empty", "no-link",
        "last-link", "name-shaped-like-a-date", "name-with-escaped-link"])
def test_the_day_on_x_date_link_is_read(c, after, day):
    parse = contract_module(c)._parse_oembed
    assert parse(200, x_answer(after)["body"].encode())["day"] == day


def test_a_date_inside_the_post_text_is_not_the_publish_date(c):
    parse = contract_module(c)._parse_oembed
    text = 'we met on <a href="https://t.co/abc">March 1, 2006</a>'
    assert parse(200, x_answer("&mdash; jack (@jack)", text)["body"].encode())["day"] == ""
    assert parse(200, x_answer(date_link("March 21, 2006"), text)["body"].encode())["day"] == "2006-03-21"


def test_a_post_from_before_snowflake_ids_is_dated_from_x_date_link(c, direct_vm, net, vote):
    # Live on studionet, jack/20 got no date: it was restated as "The author is currently setting up their
    # Twitter account." and came back UNVERIFIABLE.
    direct_vm.mock_web(r"publish\.x\.com/oembed", JACK_20)
    mock_search(direct_vm)
    mock_extract(direct_vm, claim="On 21 March 2006, the author was setting up a Twitter account")
    mock_judge(direct_vm, "TRUE", ids=("W1",), reasoning="The first post on the service dates from that day [W1].")
    c.check_post(JACK_20_URL, [], False)
    extract, judge = net.prompts
    assert "The post is by the X account @jack (the author) and was published 2006-03-21; resolve words like 'today'" in extract
    assert '(for example "On 21 March 2006, the author ...")' in extract
    assert 'never "currently" or "now"' in extract
    assert "The claim comes from a post by the X account @jack (the author), published 2006-03-21." in judge
    direct_vm.clear_mocks()
    direct_vm.mock_web(r"publish\.x\.com/oembed", JACK_20)
    mock_search(direct_vm)
    mock_vote(direct_vm, "TRUE", ids=("W1",))
    assert vote() is True
    assert "The claim comes from a post by the X account @jack (the author), published 2006-03-21." in net.prompts[-1]


def test_a_validator_redoing_the_extraction_gets_the_same_date(c, direct_vm, net, vote):
    direct_vm.mock_web(r"publish\.x\.com/oembed", JACK_20)
    mock_extract(direct_vm, checkable=False, claim="")
    with direct_vm.expect_revert("not_checkable: "):
        c.check_post(JACK_20_URL, [], False)
    assert vote() is True
    assert len(net.prompts) == 2 and all("(the author) and was published 2006-03-21;" in p for p in net.prompts)
    assert net.prompts[0] == net.prompts[1]  # the validator's extraction prompt is the leader's, handle included


def test_a_snowflake_id_keeps_its_own_time(c, direct_vm, net, vote):
    mock_post(direct_vm)  # X's date link says November 8, 2026; the id says 2024-11-03 09:03 UTC
    mock_all(direct_vm)
    c.check_post(POST_URL, [], False)
    direct_vm.clear_mocks()
    mock_validator_side(direct_vm, "FALSE")
    assert vote() is True
    extract, judge, voting = net.prompts
    assert "(the author) and was published 2024-11-03 09:03 UTC;" in extract
    assert '(for example "On 3 November 2024, the author ...")' in extract
    assert f"The claim comes from a post by the X account @jack (the author), published 2024-11-03 09:03 UTC. {POST_DAY} {POST_UTC}\n" in judge
    assert f"The claim comes from a post by the X account @jack (the author), published 2024-11-03 09:03 UTC. {POST_DAY} {POST_UTC}\n" in voting
    assert not any("2026-11-08" in p for p in net.prompts)


@pytest.mark.parametrize("after", [date_link("Smarch 21, 2006"), "&mdash; jack (@jack)"], ids=["malformed", "missing"])
def test_a_post_from_before_snowflake_ids_without_a_readable_date_gets_none(c, direct_vm, net, vote, after):
    direct_vm.mock_web(r"publish\.x\.com/oembed", x_answer(after))
    mock_all(direct_vm)
    c.check_post(JACK_20_URL, [], False)
    direct_vm.clear_mocks()
    direct_vm.mock_web(r"publish\.x\.com/oembed", x_answer(after))
    mock_search(direct_vm)
    mock_vote(direct_vm, "FALSE")
    assert vote() is True
    assert len(net.prompts) == 3
    for p in net.prompts:
        assert "The post was published" not in p and "a post published" not in p and "the author ..." not in p
        assert "called Twitter until 2023" not in p  # no day, so no post-day sentence


# ---------------------------------------------------------------- F2: the post itself shows X existed that day


def test_f2_the_first_post_on_x_is_judged_knowing_x_and_the_account_existed_that_day(c, direct_vm, net, vote):
    # Live on studionet, jack/20 ("just setting up my twttr", 21 March 2006) came out FALSE: the panel reasoned
    # that Twitter did not exist before its public launch in July 2006, so a post of that day "could not be
    # about setting up a Twitter account", ignoring that the post itself is on X with that date.
    direct_vm.mock_web(r"publish\.x\.com/oembed", JACK_20)  # a pre-Snowflake id: the day comes from oEmbed
    mock_search(direct_vm)
    mock_extract(direct_vm, claim="On 21 March 2006, the author was setting up a Twitter account")
    mock_judge(direct_vm, "TRUE", ids=("W1",), reasoning="The first post on the service dates from that day [W1].")
    assert c.get_check(c.check_post(JACK_20_URL, [], False))["verdict"] == "TRUE"
    extract, judge = net.prompts
    assert f"Today is 2026-11-09 (UTC). The claim comes from a post by the X account @jack (the author), published 2006-03-21. {POST_DAY} {POST_UTC}\n" in judge
    assert POST_DAY not in extract  # the extraction does not judge truth
    direct_vm.clear_mocks()
    direct_vm.mock_web(r"publish\.x\.com/oembed", JACK_20)
    mock_search(direct_vm)
    mock_vote(direct_vm, "TRUE", ids=("W1",))
    assert vote() is True
    assert f"Today is 2026-11-09 (UTC). The claim comes from a post by the X account @jack (the author), published 2006-03-21. {POST_DAY} {POST_UTC}\n" in net.prompts[-1]


def test_f2_the_post_day_sentence_is_plain_and_vouches_only_for_existence(c):
    assert contract_module(c).POST_DAY == POST_DAY
    assert POST_DAY.isascii() and chr(0x2014) not in POST_DAY  # no em dash
    assert POST_DAY.count(".") == 1 and POST_DAY.endswith(".")  # one sentence
    assert "does not show when that launch happened" in POST_DAY  # never makes a launch claim TRUE


def test_f2_the_post_day_sentence_names_x_so_a_claim_about_another_product_cannot_borrow_it(c, direct_vm, net, vote):
    # Every post with a known day gets the sentence, so most posts it reaches are years after X's launch, and many
    # claim that some other product exists or has launched. Were it to say "the service", a model could read
    # "existed then, even if that was before the service's public launch" as said of the claim's product.
    leak = "GPT-6 is already running inside OpenAI, public launch next month"
    claim = "On 3 November 2024, OpenAI was already running GPT-6 internally before its public launch"
    mock_post(direct_vm, "leaker", leak)  # a Snowflake id: published 2024-11-03 09:03 UTC
    mock_search(direct_vm)
    mock_extract(direct_vm, claim=claim)
    mock_judge(direct_vm, "UNVERIFIABLE", ids=())
    assert c.get_check(c.check_post(POST_URL, [], False))["verdict"] == "UNVERIFIABLE"
    direct_vm.clear_mocks()
    mock_post(direct_vm, "leaker", leak)
    mock_search(direct_vm)
    mock_vote(direct_vm, "UNVERIFIABLE", ids=())
    assert vote() is True
    extract, judge, voting = net.prompts
    for prompt in (judge, voting):
        first = prompt.split("\n", 1)[0]  # the sentence sits on the first line, before the untrusted data
        assert first.endswith(f"{POST_DAY} {POST_UTC}")
        assert "shows that X and the author's account existed then, even if that was before X's public launch" in first
        assert "service" not in first  # nothing in it can stand for a product the claim names
    assert "called Twitter until 2023" not in extract


def test_f2_a_typed_claim_never_gets_the_post_day_sentence(c, direct_vm, net, vote):
    mock_all(direct_vm)
    c.check_claim("Jack Dorsey posted the first message on Twitter on 21 March 2006", [], False)
    direct_vm.clear_mocks()
    mock_search(direct_vm)
    mock_vote(direct_vm, "FALSE")
    assert vote() is True
    assert len(net.prompts) == 3  # extraction, judgement and one vote
    for p in net.prompts:
        assert "called Twitter until 2023" not in p and "a post published" not in p and "The post was published" not in p
