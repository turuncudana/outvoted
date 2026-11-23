"""F4: the claim check (a post's claim never carries the post's words), the leader's re-ask and not_checkable
fallback, the validators' mirror, and the shared POST_CLAIM / POST_AUTHOR sentences (F4 meta-claims, F5)."""
import json
import sys

import pytest

from outvoted_mocks import mock_judge, mock_search, mock_vote, rss

ELLEN_URL = "https://x.com/TheEllenShow/status/440322224407314432"
ELLEN_TEXT = "If only Bradley's arm was longer. Best photo ever. #oscars pic.twitter.com/C9U5NOtGap"
ELLEN_CLAIM = ("On 3 March 2014, a photograph posted by the author with the caption 'If only Bradley's arm was longer. "
               "Best photo ever.' and the hashtag #oscars was taken at the Oscars event.")  # stored live as check 4
JACK_TEXT = "just setting up my twttr"
CURIOSITY_TEXT = "I'm safely on the surface of Mars. GALE CRATER I AM IN YOU!!! #MSL"
FUNDING_TEXT = "Am considering taking Tesla private at $420. Funding secured."
T13_TEXT = ("\U0001F534 #AlertaT13 | Histórico: #Perseverance se posa exitosamente sobre la superficie de Marte. "
            "» https://t.co/x pic.twitter.com/y")
CLEAN = "At the 86th Academy Awards on 2 March 2014, Bradley Cooper took a group photo of several stars."
NEWS = rss(("Oscars selfie becomes most shared photo", "https://news.google.com/rss/articles/e1", "Reuters",
            "https://www.reuters.com"))

# Every claim a leader proposed for a post in research/outvoted-smoke-2.json and -3.json, on every contract and round.
SAVED = [
    (JACK_TEXT, "On 21 March 2006, an individual set up a new account on a social media platform referred to as "
                "'twttr'.", False),
    (JACK_TEXT, "On 21 March 2006, the author was setting up a Twitter account.", False),
    (JACK_TEXT, "On 21 March 2006, the author was setting up their Twitter account.", False),
    (JACK_TEXT, "On 21 March 2006, the author was setting up their twttr account, the early name of Twitter.", False),
    (JACK_TEXT, "On 21 March 2006, the author is setting up their account on twttr, the early name of Twitter.", False),
    (JACK_TEXT, "On 21 March 2006, the author was setting up their twttr, the early name of Twitter, account.", False),
    (FUNDING_TEXT, "On 7 August 2018, funding was secured to take Tesla private at $420 per share.", False),
    (T13_TEXT, "On 18 February 2021, Perseverance successfully landed on the surface of Mars.", False),
    (ELLEN_TEXT, ELLEN_CLAIM, True),
    (CURIOSITY_TEXT, "On 6 August 2012, the author was safely on the surface of Mars in Gale Crater.", False),
]

# Short factual posts (5 to 12 words, headline style), honest restatements (pass) and copies (fire).
TABLE = [
    ("NASA's Perseverance rover has landed on Mars!", "On 18 February 2021, NASA's Perseverance rover landed on Mars.",
     False),
    ("NASA's Perseverance rover has landed on Mars!", "NASA's Perseverance rover has landed on Mars.", True),  # whole
    ("Queen Elizabeth II has died at the age of 96.", "On 8 September 2022, Queen Elizabeth II died at the age of 96.",
     False),
    ("Apple's quarterly revenue rose 8 percent to $94.9 billion.",
     "On 1 August 2024, Apple's quarterly revenue grew 8 percent to $94.9 billion.", False),
    ("Apple's quarterly revenue rose 8 percent to $94.9 billion.",
     "On 1 August 2024, Apple's quarterly revenue rose 8 percent to $94.9 billion.", True),  # 5+ content words
    ("Apple's quarterly revenue rose 8 percent to $94.9 billion.", "Apple said 'quarterly revenue rose 8 percent'.",
     True),  # a quote
    ("Scientists confirm water ice on the Moon's south pole.",
     "Scientists confirmed water ice on the Moon's south pole.", False),  # 4 content words: below CLAIM_PLAIN
    ("Lionel Messi joins Inter Miami from Paris Saint-Germain.",
     "Lionel Messi joined Inter Miami from Paris Saint-Germain in July 2023.", False),
    ("Lionel Messi joins Inter Miami from Paris Saint-Germain.",
     "In July 2023, Lionel Messi joins Inter Miami from Paris Saint-Germain.", False),  # names and one verb (review)
    ('Our new album "Midnight Rain Tonight" is out now everywhere!',
     'On 4 March 2024, the author released the album "Midnight Rain Tonight".', False),  # a quoted title
    ('Our new album "Midnight Rain Tonight" is out now everywhere!',
     'The author said the album "is out now everywhere".', True),
    ("Magnitude 7.8 earthquake strikes near Kaikoura, New Zealand",
     "On 14 November 2016, an earthquake of magnitude 7.8 struck near Kaikoura, New Zealand.", False),
    ("Just landed in Tokyo for the first show of the tour",
     "On 3 May 2024, the author landed in Tokyo for the first show of their tour.", False),
    ("Heavy snow closes all schools in Denver today", "On 14 March 2024, heavy snow closed all schools in Denver.",
     False),
    ("Heavy snow closes all schools in Denver today", "On 14 March 2024, 'heavy snow closes all schools' in Denver.",
     True),
    ("Twitter is now X.", "On 23 July 2023, Twitter was renamed X.", False),
    ("Kylian Mbappe to Real Madrid", "Kylian Mbappe joined Real Madrid in 2024.", False),
    ("Le Tour de France 2024 partira de Florence le 29 juin.",
     "The 2024 Tour de France started in Florence on 29 June 2024.", False),
    ("Der Berliner Flughafen BER ist heute endlich eröffnet worden.",
     "On 31 October 2020, Berlin's BER airport finally opened.", False),
    (JACK_TEXT, "Jack Dorsey's first post on 21 March 2006 read just setting up my twttr.", True),  # the whole post
    (JACK_TEXT, "On 21 March 2006, the author was setting up my twttr.", True),  # all but one word
    (CURIOSITY_TEXT, "On 6 August 2012, NASA's Curiosity rover landed safely on the surface of Mars in Gale Crater.",
     False),
    (CURIOSITY_TEXT, "The author said 'GALE CRATER I AM IN YOU'.", True),  # capitals are not a title
    (ELLEN_TEXT, "The photo's caption reads “Bradley's arm was longer”.", True),  # curly quotes
    (ELLEN_TEXT, "The author called it \"Best photo ever\" at the Oscars.", True),
    (ELLEN_TEXT, "The caption says 'Ｉf only Brad​ley's arm was longer'.", True),  # fullwidth, zero width
    (ELLEN_TEXT, "The author wrote \"Bes​t pho­to ev⁠er\" that night.", True),  # invisible splits
    ("Gone with the Wind turns 85 today", 'The film "Gone with the Wind" turned 85 on 15 December 2024.', False),
    ("watching gone with the wind tonight", 'On 2 May 2024, the author watched the film "Gone with the Wind".', True),
    # a title only the claim capitalizes is still the post's words (known cost: the leader asks again)
    (ELLEN_TEXT, 'The author called it the "Best Photo Ever" at the Oscars.', True),  # title case is no escape
    (FUNDING_TEXT, 'On 7 August 2018, the author said "funding secured" for taking Tesla private.', True),
    (FUNDING_TEXT, 'On 7 August 2018, the author wrote "Funding Secured" about Tesla.', True),
    (FUNDING_TEXT, "On 7 August 2018, the author was considering taking Tesla private at $420 and funding was "
                   "secured.", False),  # the natural restatement of a 9-word post
    ("SpaceX's Starship completed its first full orbital flight test today",
     "On 6 June 2024, SpaceX's Starship finished its first complete orbital test flight.", False),
    ("SpaceX's Starship completed its first full orbital flight test today",
     "On 6 June 2024, SpaceX's Starship completed its first full orbital flight test.", True),  # 7 content words
    ("Real Madrid have won the Champions League for a record 15th time",
     "On 1 June 2024, Real Madrid won the Champions League for a record 15th time.", False),
    ("Real Madrid have won the Champions League for a record 15th time",
     'On 1 June 2024, Real Madrid won the Champions League for a "record 15th time".', True),
    ("Watch the trailer for 'The Last of Us' season two, out in April",
     "HBO released a trailer for 'The Last of Us' season two, which premieres in April 2025.", False),
]


def mod(proxy):
    return sys.modules[type(object.__getattribute__(proxy, "_instance")).__module__]


def x_post(author, text, date):
    after = f'&mdash; {author} (@{author}) <a href="https://twitter.com/{author}/status/1">{date}</a>'
    return {"status": 200, "body": json.dumps({
        "author_url": f"https://twitter.com/{author}",
        "html": f'<blockquote class="twitter-tweet"><p lang="en" dir="ltr">{text}</p>{after}</blockquote>'})}


ELLEN_POST = x_post("theellenshow", ELLEN_TEXT, "March 3, 2014")


def extraction(vm, claim, again=None, checkable=True, forecast=False, again_checkable=True, again_forecast=False):
    """The first extraction answers claim; the re-ask (the prompt with CLAIM_AGAIN) answers again. The re-ask
    pattern is registered first: the first matching mock answers."""
    if again is not None:
        vm.mock_llm(r"An earlier answer to this request", json.dumps(
            {"checkable": again_checkable, "forecast": again_forecast, "claim": again, "query": "Oscars 2014 selfie"}))
    vm.mock_llm(r"You prepare a fact-check", json.dumps(
        {"checkable": checkable, "forecast": forecast, "claim": claim, "query": "Oscars 2014 selfie"}))


@pytest.mark.parametrize("text,claim,copies", SAVED + TABLE)
def test_f4_claim_check_on_saved_and_short_factual_posts(c, text, claim, copies):
    m = mod(c)
    assert m._claim_copies(claim, text) is copies
    assert m._claim_copies(claim, text) is m._claim_copies(claim, text)  # pure


def test_f4_the_claim_check_numbers_and_words(c):
    m = mod(c)
    assert (m.CLAIM_PLAIN, m.CLAIM_WHOLE, m.CLAIM_QUOTE_RUN, m.CLAIM_QUOTE_CONTENT) == (5, 4, 3, 2)
    words, free, caps = m._post_words(ELLEN_TEXT)
    assert [w for w, f in zip(words, free) if not f] == ["arm", "longer", "best", "photo", "ever", "oscars"]
    words, free, caps = m._post_words(FUNDING_TEXT)
    assert [w for w, f in zip(words, free) if f] == ["am", "tesla", "at", "420"]  # "Am" starts a sentence
    assert m._post_words("NASA rover. GALE CRATER")[1] == [True, False, True, False]
    assert m._claim_copies("Bitcoin hits 100k", "Bitcoin hits 100k") is False  # 3 words: never whole
    assert m._claim_copies("It said 'one two three'", "one two three four five six") is True
    assert m._claim_copies("It said 'one two'", "one two three four five six") is True  # 2 quoted content words
    assert m._claim_copies("It said 'one'", "one two three four five six") is False  # 1 quoted word
    assert m._claim_copies("It said 'the one'", "the one two three four five six") is False  # 1 content word in 2
    assert m._post_words("Funding secured.")[2] == [True, False]
    assert m._claim_copies("See https://t.co/abc arm was longer best photo", "https://t.co/abc") is False


def test_f4_the_leader_asks_again_once_and_stores_the_clean_claim(c, direct_vm, net, vote, capsys):
    direct_vm.mock_web(r"publish\.x\.com/oembed", ELLEN_POST)
    mock_search(direct_vm, news=NEWS)
    extraction(direct_vm, ELLEN_CLAIM, again=CLEAN)
    mock_judge(direct_vm, "TRUE", short="Coverage confirms a group photo at the 2014 ceremony", ids=("N1",),
               reasoning="Reuters reports the group photo [N1].")
    check = c.get_check(c.check_post(ELLEN_URL, [], False))
    assert check["claim"] == CLEAN and check["verdict"] == "TRUE"
    first, second = (p for p in net.prompts if p.startswith("You prepare a fact-check"))
    assert second.count(mod(c).CLAIM_AGAIN) == 1 and second.replace(" " + mod(c).CLAIM_AGAIN, "") == first
    news = [i for i, u in enumerate(net.urls) if "news.google.com/rss/search" in u]
    assert news and len([p for p in net.prompts[:3] if p.startswith("You prepare")]) == 2  # both before the search
    direct_vm.clear_mocks()
    direct_vm.mock_web(r"publish\.x\.com/oembed", ELLEN_POST)
    mock_search(direct_vm, news=NEWS)
    mock_vote(direct_vm, "TRUE")
    net.reset()
    capsys.readouterr()
    assert vote() is True and capsys.readouterr().out.strip() == "VJ2:TRUE:1"
    assert not any(p.startswith("You prepare a fact-check") for p in net.prompts)  # validators never re-extract


def test_f4_a_claim_that_still_copies_ends_as_not_checkable_and_validators_agree(c, direct_vm, net, leader_out, vote,
                                                                               capsys):
    direct_vm.mock_web(r"publish\.x\.com/oembed", ELLEN_POST)
    extraction(direct_vm, ELLEN_CLAIM, again="The photo's caption reads 'Bradley's arm was longer'.")
    with pytest.raises(Exception, match="not_checkable"):
        c.check_post(ELLEN_URL, [], False)
    assert leader_out() == {"error": "not_checkable"}
    assert not any("news.google.com" in u for u in net.urls)  # no search after the fallback
    # A validator whose own first claim copies counts it as not_checkable, with one model call.
    direct_vm.clear_mocks()
    direct_vm.mock_web(r"publish\.x\.com/oembed", ELLEN_POST)
    extraction(direct_vm, ELLEN_CLAIM, again=CLEAN)
    net.reset()
    capsys.readouterr()
    assert vote() is True and capsys.readouterr().out.strip() == "VJ2:not_checkable:1"
    assert len(net.prompts) == 1
    # A validator whose first claim is clean disagrees, as for any not_checkable split.
    direct_vm.clear_mocks()
    direct_vm.mock_web(r"publish\.x\.com/oembed", ELLEN_POST)
    extraction(direct_vm, CLEAN)
    capsys.readouterr()
    assert vote() is False and capsys.readouterr().out.strip() == "VJ2:OK:0"


def test_f4_a_re_ask_that_finds_a_forecast_is_mirrored_by_validators(c, direct_vm, net, leader_out, vote, capsys):
    direct_vm.mock_web(r"publish\.x\.com/oembed", ELLEN_POST)
    extraction(direct_vm, ELLEN_CLAIM, again="x", again_forecast=True)
    with pytest.raises(Exception, match="forecast"):
        c.check_post(ELLEN_URL, [], False)
    direct_vm.clear_mocks()
    direct_vm.mock_web(r"publish\.x\.com/oembed", ELLEN_POST)
    extraction(direct_vm, ELLEN_CLAIM, again="x", again_forecast=True)
    net.reset()
    capsys.readouterr()
    assert vote() is True and capsys.readouterr().out.strip() == "VJ2:forecast:1"
    assert len(net.prompts) == 2 and net.prompts[1].count(mod(c).CLAIM_AGAIN) == 1


def test_f4_validators_refuse_a_leader_claim_that_copies(c, direct_vm, net, vote, capsys):
    direct_vm.mock_web(r"publish\.x\.com/oembed", ELLEN_POST)
    mock_search(direct_vm, news=NEWS)
    extraction(direct_vm, CLEAN)
    mock_judge(direct_vm, "TRUE", short="Coverage confirms it", ids=("N1",), reasoning="Reuters [N1].")
    c.check_post(ELLEN_URL, [], False)
    lead = direct_vm._captured_validators[-1][0]
    direct_vm.clear_mocks()
    direct_vm.mock_web(r"publish\.x\.com/oembed", ELLEN_POST)
    mock_search(direct_vm, news=NEWS)
    mock_vote(direct_vm, "TRUE")
    for claim in (ELLEN_CLAIM, "The author called it \"Best photo ever\" at the Oscars.",
                  "The caption says 'Ｉf only Brad​ley's arm was longer'."):
        capsys.readouterr()
        assert vote(dict(lead, claim=claim)) is False
        assert capsys.readouterr().out.strip() == "VJ2:MISMATCH:0"
    capsys.readouterr()
    assert vote(lead) is True


def test_f4_typed_claims_are_never_claim_checked(c, direct_vm, net, vote, capsys):
    claim = 'René Descartes wrote "Je pense, donc je suis" in 1637'  # the typed text is its own "post"
    mock_search(direct_vm)
    direct_vm.mock_llm(r"You prepare a fact-check", json.dumps(
        {"english": True, "checkable": True, "forecast": False, "query": "Descartes Je pense donc je suis 1637"}))
    mock_judge(direct_vm, "TRUE", ids=("N1",))
    check = c.get_check(c.check_claim(claim, [], False))
    assert check["claim"] == claim and len([p for p in net.prompts if p.startswith("You prepare")]) == 1
    for p in net.prompts:
        for absent in ("An earlier answer", '"The author" means', "a description of the post"):
            assert absent not in p


def test_f4_post_claim_and_post_author_are_shared_and_plain(c, direct_vm, net, vote):
    m = mod(c)
    for s in (m.POST_CLAIM, m.POST_AUTHOR, m.CLAIM_AGAIN):
        assert s.isascii() and chr(0x2014) not in s and chr(0x2013) not in s
    assert m.POST_CLAIM.endswith("What the post's own words say the author did or is doing is a fact about the "
                                 "world and counts.")
    assert m.POST_AUTHOR.endswith("This does not tell you who runs any account.")
    for s in (m.POST_CLAIM, m.POST_AUTHOR):
        assert "true" not in s.lower() and "evidence" not in s.lower()
    assert m.CLAIM_AGAIN.endswith("If the post states no fact about the world, it is not checkable.")
    assert "or say who or what they are" in m.POST_WRITING
    direct_vm.mock_web(r"publish\.x\.com/oembed", ELLEN_POST)
    mock_search(direct_vm, news=NEWS)
    extraction(direct_vm, CLEAN)
    mock_judge(direct_vm, "TRUE", short="Coverage confirms it", ids=("N1",), reasoning="Reuters [N1].")
    c.check_post(ELLEN_URL, [], False)
    direct_vm.clear_mocks()
    direct_vm.mock_web(r"publish\.x\.com/oembed", ELLEN_POST)
    mock_search(direct_vm, news=NEWS)
    mock_vote(direct_vm, "TRUE")
    vote()
    extraction_p, judge, voting = net.prompts
    assert extraction_p.count(m.POST_CLAIM) == 1 and voting.count(m.POST_CLAIM) == 1 and m.POST_CLAIM not in judge
    assert all(p.count(m.POST_AUTHOR) == 1 for p in (extraction_p, judge, voting))
    assert all(p.split("\n")[1] == m.POST_AUTHOR for p in (extraction_p, judge, voting))  # right after the opener
    assert "is fine. " + m.POST_CLAIM + "\n\"query_ok\"" in voting
    assert ("when it states no fact about the world (only an opinion, or a caption that only reacts to a "
            "picture), it is not checkable") in extraction_p
    assert "state the event itself, naming what the post names, rather than what the author did" in extraction_p


# Changes after review (research/f4-design.md): each row was a reviewer's failing case.
OSCARS_CAPS = "IF ONLY BRADLEY'S ARM WAS LONGER. BEST PHOTO EVER. #OSCARS"
CASA_TEXT = "Ya está disponible la última temporada de La casa de papel en Netflix"
REVIEW = [
    ("Top Gun 2 smashes the box office record this weekend", 'The film "Top Gun 2" set a box office record.', False),
    (OSCARS_CAPS, 'the author called it the "best photo ever" at the Oscars', True),  # capitals are not names
    ("BEST PHOTO EVER. #OSCARS", 'the author posted the "BEST PHOTO EVER" from the Oscars', True),
    (OSCARS_CAPS, "On 3 March 2014, the author shared a photo from the Oscars with the caption 'best photo ever'.",
     True),
    ("BREAKING: NASA'S PERSEVERANCE ROVER HAS LANDED ON MARS",
     "On 18 February 2021, NASA's Perseverance rover landed on Mars.", False),
    ("Water found on the Moon", "Water was found on the Moon, NASA announced in October 2020", False),
    ("Argentina won the World Cup", "Argentina won the World Cup in 2022", False),
    ("Germany won the World Cup!", "Germany won the World Cup in Brazil in 2014", False),
    ("Real Madrid win the Champions League!", "Real Madrid win the Champions League for the 15th time in 2024", False),
    (CASA_TEXT, "The final season of La casa de papel was released on Netflix on 3 December 2021", False),
    (CASA_TEXT, 'The final season of "La casa de papel" was released on Netflix on 3 December 2021', True),  # re-ask
    # Known cost: a lowercase post's names count as content words, so their restatement fires and the leader asks
    # again (no safe deterministic fix: reading names from the claim's capitals reopens the title-case escape).
    ("nasa's james webb space telescope launched today",
     "NASA's James Webb Space Telescope launched on 25 December 2021", True),
    ("the berlin marathon world record was broken today",
     "The Berlin Marathon world record was broken on 25 September 2022", True),
]
QUOTE_PAIRS = [(chr(0x2039), chr(0x203A)), (chr(0x300C), chr(0x300D)), (chr(0x300E), chr(0x300F)), ("``", "''")]


@pytest.mark.parametrize("text,claim,copies", REVIEW)
def test_f4_review_claim_check_rows(c, text, claim, copies):
    assert mod(c)._claim_copies(claim, text) is copies


@pytest.mark.parametrize("o,cl", QUOTE_PAIRS)
def test_f4_review_every_quotation_mark_style_is_a_quote(c, o, cl):
    m = mod(c)
    assert m._claim_copies(f"At the 2014 Oscars, the author called the group selfie {o}Best photo ever{cl}.",
                           ELLEN_TEXT) is True
    assert m._claim_copies(f"At the 2014 Oscars, the author called the group selfie {o}a fine picture{cl}.",
                           ELLEN_TEXT) is False


def test_f4_review_capitals_are_names_only_in_a_post_with_small_letters(c):
    m = mod(c)
    assert m._post_words("BEST PHOTO EVER")[1] == [False, False, False]
    assert m._post_words("NASA rover. GALE CRATER")[1] == [True, False, True, False]


def test_f4_review_prompt_wording(c):
    m = mod(c)
    assert "unless they are a title" not in m.CLAIM_AGAIN and "not even a title" in m.CLAIM_AGAIN
    assert "wrote something" not in m.POST_CLAIM and "posted, shared or wrote the post" in m.POST_CLAIM


def test_f4_review_validators_refuse_unusual_quotation_marks(c, direct_vm, net, vote, capsys):
    direct_vm.mock_web(r"publish\.x\.com/oembed", ELLEN_POST)
    mock_search(direct_vm, news=NEWS)
    extraction(direct_vm, CLEAN)
    mock_judge(direct_vm, "TRUE", short="Coverage confirms it", ids=("N1",), reasoning="Reuters [N1].")
    c.check_post(ELLEN_URL, [], False)
    lead = direct_vm._captured_validators[-1][0]
    direct_vm.clear_mocks()
    direct_vm.mock_web(r"publish\.x\.com/oembed", ELLEN_POST)
    mock_search(direct_vm, news=NEWS)
    mock_vote(direct_vm, "TRUE")
    capsys.readouterr()
    assert vote(dict(lead, claim=f"The author called it {chr(0x300C)}Best photo ever{chr(0x300D)}.")) is False
    assert capsys.readouterr().out.strip() == "VJ2:MISMATCH:0"


CASA_POST = x_post("netflixes", CASA_TEXT, "December 3, 2021")
CASA_QUOTED = 'The final season of "La casa de papel" was released on Netflix on 3 December 2021.'
CASA_PLAIN = "The final season of La casa de papel was released on Netflix on 3 December 2021."


def test_f4_review_a_quoted_sentence_case_title_is_restated_on_the_second_ask(c, direct_vm, net, vote, capsys):
    direct_vm.mock_web(r"publish\.x\.com/oembed", CASA_POST)
    mock_search(direct_vm, news=NEWS)
    extraction(direct_vm, CASA_QUOTED, again=CASA_PLAIN)
    mock_judge(direct_vm, "TRUE", short="Coverage confirms the release", ids=("N1",), reasoning="Reuters [N1].")
    check = c.get_check(c.check_post("https://x.com/netflixes/status/1", [], False))
    assert check["claim"] == CASA_PLAIN
    direct_vm.clear_mocks()
    direct_vm.mock_web(r"publish\.x\.com/oembed", CASA_POST)
    mock_search(direct_vm, news=NEWS)
    mock_vote(direct_vm, "TRUE")
    capsys.readouterr()
    assert vote() is True and capsys.readouterr().out.strip() == "VJ2:TRUE:1"
