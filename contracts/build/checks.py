# v0.4.0
# { "Depends": "py-genlayer:kzybg95x1gn21dw72m7hyg0maaap04n4nx55j9yt6fkdqxtz6bz0" }
_x='Wikipedia'
_w='https://'
_v='%Y-%m-%d'
_u='json'
_t='post'
_s='domain'
_r='replace'
_q='text_hash'
_p='not_english'
_o='MISLEADING'
_n='FALSE'
_m='claim_ok'
_l='label'
_k='evidence'
_i='line'
_h='day'
_g='bad_url'
_f='checkable'
_e='forecast'
_d='post_unavailable'
_c='evidence_count'
_a='lang'
_Y='x_unavailable'
_X='utf-8'
_W='not_checkable'
_V='.'
_U='truncated'
_T='has_media'
_S='UNVERIFIABLE'
_R=None
_Q='sources'
_P='confidence'
_O=True
_N='summary'
_M='reasoning'
_L=' '
_K='verdict'
_J='outlet'
_I='url'
_H='text'
_G='query'
_F='id'
_E='author'
_D='title'
_C='error'
_B='claim'
_A=False
import genlayer as gl
from genlayer.types import*
from genlayer.storage import TreeMap,allow as allow_storage
import hashlib,html,ipaddress,json,re,typing,unicodedata
from dataclasses import dataclass
from datetime import datetime,timedelta,timezone
from urllib.parse import quote,quote_plus,unquote,urlparse
import base64 as _b,json as _j,zlib as _z
_Z=_j.loads(_z.decompress(_b.b85decode('c-p;L3v(N{5&kQv+L1+@qAa;jrW)39oQyNBlJTQ)>Qg=79ms=q2QY^_Q;g~V-fwqt4^ndMOs1Xj$RzKuz`nlycJcZkuj^Hqo}4(d4wI$#%fd`jU!GJUoCKq*G@s?gxpBuYpC2xZbNo$>&G7%!xWk{$560@?Kd<%i&-ai2c6l_L#*fFBciSIFGyI$+lTW-fy7vc`)t(2ht=DU;+m?QA3xiKA>3UnQZC#scgkR{O_|2ZI&3tROQQDi!_ow62KYbXTgj&~4I5|p^3_qRS|1hH6PiDWrOp@n!N3)M?`H_uoh?n(SJePlXGu*{e7C3{%(d>1StdB46MH9%E(Y+JeUN(<QoUfH}zFFqVytA2cso6H}ovG}?>Um+dr45DAnRUx;T{ULA&_yu3;p-{(J|<yDv%mjN_876sfBY~y<_~9s4@a~19a=)l%~We3woj<HF56bww$4YhaeN3-NiwGuFLGV0l@GPDL1m^ewaLb6RoQpCHp*8j^Cl?P=h}vPLTg^B%x3(Xc42L*u?k+*)kf*1woc)nR;6`KZTR&^g|=l-x-u%wO?qWAdgZZO7B=LvcC#|7&heaH9Xy@L5e=4FK1B|Ti4-!Uq9;>jYgNIR*aH8Y@+<4CcVnF5t-oR=wEC$rp~kN)@u{AhB1{u^tX@2O`FP5Ew~kUF_v<h`4y2}OQ;|Wi14W_9CbanLhfkm1zS^=q*Ohn6iF&daNXtw}D?5i#VI=()hg&uC!lsa5T#XmukF{@#Or@r(Vb5ZdIHl%Bt+7L~fvPKCv6o1wB(+-j#$|X^(AiY#5o&sAU;;;uaxlU|%tUKLJTdkg!<gO&BdV}c|9tZN>EnlAJ-PTsG)ui$pW<|^=1mRXhQNOCt~S?@VXpOZi5<znWNzQo86RY!Q|y-J+ASdiA4{Vhmhwg~FaGuT*^{rIJpA(Mz7e~i3#P6MT8b4fam=+Tieq>Z-bZ*~hq+F#mKAG%<@~xZ8Fun8nyNiV#g5=9`+F?fvT=HCRoNg5Qd^tE!3RiBd?nL$r?QzC6hM+gMSe)qB@1AV#?>5zL(L}Y`^qfv*t*QD4F16Ci5uzwS;)IEQ4iG$UQ<g8*Qoi1g;$0{m$Hm3>&WHB;+TVmSFhO7sdi*9EP|Qw0%8lHuM;OxCu-B-ks$HB2#KLJAbnsAjzcm=5Npyd;Ug#OHHVXSRDa~%qBUMn$w6+Hd2%2U*EvM(c%2Z)Rwk|apop#j#DTduXD@U~XIZF~@v8zFuL_+~7U9)Z<+BEnHb$Czio4pvqCpf!LRK|D;P_-2S}n{PX;uL=fHvJjSgpFkx<%zn1+;-~1!A{h<q5zR77nmDSVnGdVG1rmCO`#pp%|QE1QFctq1~=L0AGW|)q#Cl>MVvWPUl!vPTi)Qn+gZ&V{3?v7u}1Z@F&kri4-9<f<6b!SoPrqBfL^asV<O8>V?!yh0SfD&hDQ*7)fMgdNb~T65n6RDJU5lBu90JF_R80b;IyOU^1bOvWtjw&}VKI1Te3#A_8Hd8<$F9(9xRwb}yY5()kI6@Rd-4J~k_Q$yVLo?O9{>P<`1|Zz<d7Ce;mK<rPb$H#Vk@=lFs*q+M{djKRMkSM}Hg_1h>Wz~E!6T(6MjC=gwBjr(i$^2H+-G^JIQ=~1{_L>OJ-^<2L*I9yB+5)jQqwQNzxlB@dyMd#saBSF;aMUcx!&+Gyi6ex9B2T0^tA@PNWx8*gvn~|);4;4^=&WQq_#Tv-&F9H8K2P->&gGw}3g$3*+2Y*%%n<ZKJ?EdLl0x^yRko*|ZV$8i@3~W<Jx@~;JfIcvlC=2cu1AUBVo>z+D7@FY@B;iUU<yk=zNbcT?pj+aTfus{A(JEz}*-uwN@S7+z2>&(x!GoYTp{<py+gF}fGc0xSH0?+LZ{SE-z%dkOv;bjnFd^d>nT~RC7>h9nl7n6ydX4dd55_LR8?`3AP01;uH*79So@j~<A;TEC4de*J4d^6P*dq{;h<GLx)ZnRrvrF0Yz~d@V*{8VEkvCbg;!ZUmo^Q<&r3q-j46>pR195RFsYxiUsTj<u*pghBr^tF&a?mgx3vGbuXxf!fkwyQWAl>u^l!(g-%wUa-?Nbe%)mh920nl-0z}8+Xo7RmaC#mdXWbi_eTko%UnZ&0BMx=VxQl(sn9DZWPnChys5wIz0*cu3jANKa^B89y=(1mC@{-ZkTDd-t>ZndElSgI*(`-H9E#uBr%K!<0WR*e(4#*7(9ElP$ZX57^hwC?AQ|7nDeF4@m?45H;ROvcQ5L+Z&Msv@2$3t|Zup2{jt_r=%<wC}u4V?UrIAc^a7mb8c{>UMr=Q@y3XeHoaj7de|NVtNgJ$=E}lW5u=GwCmYa51j(g6_$cccoa6TNl4^Fw2RTP;@xyvgjhZ&T+6A@qg&TO?Lxv-T^X~Id>r=>3MXa~{VS;3v5lRuzlGfho*8P>m^Vb8q+42tWl}Ftnu<-=zYNli_PQ;uhKSj9X%b;*k%ztXHjV?3JNOSzVtc;5ZX5IwEup1aIBUjvL9tY~@jj155>*Y=Q2;*&<wsIU3C+1hRC&x@>C0-ikVGmdPmc(~9T+hg9@(q#E^&i3RUsmEbRs1g8;BQG4VMh~K~EzHEqqa+a)Bn|X)2^Ma>mHN#B5y26~}Es<-FuzYioC`_|$NL+*7t9Zz;nwFY#)LM_GphGM51um$aZHH<cT55xIeCs1VDB8#Bc@M@=`dm&+XekrEqB)H$b?5NxUmitGN`NHQ_ok%}xBKxwkJ&_G&N${dPZZnCYrV)MP~niIG$%S<-qK7x{72p=~+WG&<*o9BD9Ui7?x2$I01g2FHIi)#)L%7%6(bb9uHSN5ZiBnkJ9UOznkw?6*)^8JGkBbxVI-lYKvKZ;`zTGURAA_<;|cyEwp+02)=ej_F2{PZw$^tY)B9+jP}PxQ)8R{3hC+0W-dfNFCH$CbK1e+y`epJBy7&(98*;CbkjeRVFa`{6PGO|Z%NgF}Ge>Kui)qPF=E#025xv7fm{vtzm0=5Ou$<{GVa70&;1|2~Nkfqb$rD2;vb&O}IHv)!pZh}#{C`#T%%-1sYFPUy&ToZ5VCE5ZSjQrIR3M%s?#V9NZa11tjP+PJ~YW~MkrUQnpS<%k&WNp@!{gE<bPN=Zx@nMuGhMTC|{#yxy4T~IT>>6x<BIhLpc)ywrb_8?jk2GK?|j9%pFnmVEw6q@phA<>9ianJ$FULBy^qTxy}g%#O`y=wu~p*o}i8}a>);dYKQhEcl}w?1v<-};aPjh-Y2lgT7G_`p=XZK(ySiHt^O+Ofut8w_a8QhsoezHNk{jiu%YI$EF$MWIcFvG$%kBIGsKx<pfs!+hu1{o^4m;RB9ZiUzftN=gfj0_X=g4{9h0yVyt4gsF&VW=pEu+SPkDZqT=MBg39u|BpiFGopqgf6oh2Fe49hM5_tWXnY}DX&{v&j9we2*cXDj_EWW29o>j+K3+>USv!6O=Af~h97DM4==RDzEd5|HC6SXs0{=pawDS5inW$%Gy+?O?)My7G&NP6(qMNA5u_+S6KK(hOM$|45+@qcfbx{gyRv>7F7VcQf(4p@%ZyCvm|DNkjJD}R>GmuSVp|Wg!V7Ne<=Dg`+Zjfw23n6cN3~qs9*VOV|nqE}zY$|41M-s+c#=a@bTCsCO6zQ1yVkd(7@k4G3m}oB>>vdgM5?4f8H?cKbw1XX_<wQODoc{6`+RHf9>E?NTfV44DepZ)B7ZKbfOeBSvTkQ5?F+k<Jm2%N-IhF(&j8)p{7Iq*L?m9F^)6kFWz1|RPYocy#;km3b>7)-+MTBjavX5m1xJSNY{gHunq~C3&_zl&7^&eD&k5-7`#S3Z64sGLqFFz*g%f=Qw4e4e@ywRO-TPJcwg+nwadv#0pIv{Skc5(7%z(fbc83QwN?!BjR_H1JmN>1}2gRcg7WJFU&0`2bA!H_{{iNMgnL^@81>DsitQsIXHnObVlUq!i5$8K)SqbRHC%{U%^)wP}f;0DNj+hj{K4A(Z4x#Jo%ZG6%nL8VD80!0FxW4Sx4xK4vIJ5!)}^>Mf;J0$Lhs978yQB5#Jqp8P>ikzO^ryCjKm~fpy=gwqD9o1_ZThOIarI>kka2)!Jfy50iMk2#}eQ|m@QlAboF`ch&%>OCsE@Zk^(+scEBypTh=n3fVPSWp)uRNK_(6b*6&s;9N0BysioqLElO!o?Llxg&QVG=EN!B{5k5nsYY$^fRIt6RsR>Zz5s8q_ZS{s#KPZ1gHwf^i`AE-f13{B$d4`5I+H9(ra_9-aF3`F9t*@icMBeP~RTRMM4hWgu^hk9;)~KlisY@rU7Ei{yOT-M5IOc;7-VmnhXu8NU=nxW;s^*co^SI|k9P^ZTyGQ}sGIxHwG?E<eZ+iQW3fU;U~sp&k0kG-(Igrqt_Fmb~TEp%RGaa5Z(Hu;#DcwY#N=pp+u4iEZqV$(GM^!=9O1+ai{h?Bn%+zjW-D{@HI*RDIP>V_F1_)UKWI+`L<Y9q7s@hPeRUu89QRbey0urEZNhM8O3oDc11eXP=MU{T`%nhvPB~aty<7cL9+TCl>5qLdN&IF2B7s`q)E;kN<C)eKK#{=Rt}f-zU+8hm>$14w*@vXnPtRuK0q_sGQ`<_=#_T=&GCR%jDqlzjdK{Km')).decode(_X))
CHECK_LABELS='TRUE',_n,_o,_S
CONFIDENCE='high','medium','low'
PROMISE_STATUSES='OPEN','KEPT','BROKEN','UNCLEAR'
LABEL_WORDS={'TRUE':'True',_n:'False',_o:'Misleading',_S:'Not enough evidence'}
NEWS_SEARCH=_Z[0]
WIKI_HOST='en.wikipedia.org'
MAX_SOURCE_LINKS=3
MAX_NEWS=8
MAX_WIKI=3
MAX_CITED=6
CITED_TITLE,CITED_OUTLET=120,60
USER_PAGE='Page given by the requester'
WIKI_PREFIX='Wikipedia: '
MAX_PAGE_CHARS=6000
MAX_POST_CHARS=1500
MAX_LINK_CHARS=2000
RECHECK_AFTER=timedelta(hours=24)
RECHECK_UNVERIFIABLE_AFTER=timedelta(hours=1)
SECOND_OPINION_AFTER=timedelta(hours=1)
X_HOSTS='x.com','twitter.com','t.co','nitter.net','xcancel.com','fxtwitter.com','vxtwitter.com','fixupx.com','fixvx.com','threadreaderapp.com'
X_INSIDE_RE=re.compile('(?<![a-z0-9-])(?:'+'|'.join(re.escape(h)for h in X_HOSTS)+')(?!\\.?[a-z0-9-])',re.I)
REBIND_HOSTS='nip.io','sslip.io','xip.io','localtest.me','lvh.me','traefik.me'
HOST_RE=re.compile(_Z[1])
NEWS_HOME='https://news.google.com/'
WIKI_HOME='https://en.wikipedia.org/wiki/'
EN_DASH,EM_DASH,ELLIPSIS=chr(8211),chr(8212),chr(8230)
LT,GT=chr(8249),chr(8250)
X_POST_RE=re.compile(_Z[2],re.I|re.A)
X_AUTHOR_RE=re.compile(_Z[3],re.I|re.A)
ATTRIBUTION_RE=re.compile('\\(@([a-z0-9_]{1,15})\\)',re.I|re.A)
MEDIA_RE=re.compile('pic\\.twitter\\.com/|https?://t\\.co/',re.I)
TRUNCATED_RE=re.compile('(?:'+ELLIPSIS+_Z[4])
LINK_RE=re.compile('(?:https?://|www\\.)\\S+',re.I)
SOURCE_ID_RE=re.compile('^(?:N[1-8]|W[1-3]|U[1-3])$')
CITE_RE=re.compile('\\[([^\\[\\]]*)\\]')
CITE_ID_RE=re.compile('\\b[NWU]\\d+\\b',re.I)
X_DATE_RE=re.compile('^([A-Za-z]+) (\\d{1,2}), (\\d{4})$')
LEADING_LABEL_RE=re.compile(_Z[5]+EN_DASH+EM_DASH+']\\s*',re.I)
MONTH_NAMES='january','february','march','april','may','june','july','august','september','october','november','december'
MONTHS=tuple(m[:3]for m in MONTH_NAMES)
ISO_DATE_RE=re.compile(_Z[6],re.A)
US_DATE_RE=re.compile('\\b('+'|'.join(m.capitalize()for m in MONTH_NAMES)+'|'+'|'.join(m.capitalize()for m in MONTHS)+_Z[7],re.A)
US_YEAR_MIN,US_YEAR_MAX=1600,2100
US_DATE_NEXT_RE=re.compile(' ([a-z]+)')
US_DATE_NEXT=frozenset(('a','an','the','and','but','in','at','on','as','by','when','was','is','after','before','until','during','while','because','with','for','from'))
LEADING_YES_NO_RE=re.compile('^\\s*(?:yes|no)\\s*[:,.;](?!\\s*\\d)\\s*',re.I)
OUTCOMES={_d:_Z[8],_Y:_Z[9],_p:_Z[10],_W:_Z[11],_e:'We check what already happened.'}
EXTRACT_OUTCOMES=_p,_e,_W
LEAD_KEYS=frozenset({_f,_E,_q,_a,_T,_U,_B,_G,_K,_P,_N,_M,_Q,_c})
RULES=_Z[12]
ENGLISH_ALLOWANCE=_Z[13]
QUERY_NAMES=_Z[14]
POST_DAY=_Z[15]
POST_UTC=_Z[16]
DATE_STYLE=_Z[17]
POST_ROLE=_Z[18]
POST_WRITING=_Z[19]
POST_CLAIM=_Z[20]
POST_AUTHOR=_Z[21]
CLAIM_AGAIN=_Z[22]
COPY_MIN,COPY_MAX,COPY_SHORT_POST=4,8,5
IGNORABLE=(173,173),(847,847),(1564,1564),(4447,4448),(6068,6069),(6155,6159),(8203,8207),(8234,8238),(8288,8303),(12644,12644),(65024,65039),(65279,65279),(65440,65440),(65520,65528),(113824,113827),(119155,119162),(917504,921599)
IGNORABLE_RE=re.compile('['+''.join(f"{chr(a)}-{chr(b)}"for(a,b)in IGNORABLE)+']')
WORD_RE=re.compile('\\w+')
COPY_SKIP_RE=re.compile(_Z[23],re.I)
THE_AUTHOR_RE=re.compile('\\bthe author\\b',re.I)
QUERY_SKIP=frozenset(_Z[24].split())
@allow_storage
@dataclass
class Check:id:u256;post_id:str;author:str;lang:str;claim:str;query:str;verdict:str;confidence:str;summary:str;reasoning:str;sources:str;evidence_count:u256;flags:str;prev_id:u256;requested_by:str;created_at:str;extra:str
def _now():return datetime.now(timezone.utc)
def _now_iso():return _now().isoformat()
def _today():return _now().strftime(_v)
def _fail(code,sentence=''):raise gl.vm.UserError(f"{code}: {sentence or OUTCOMES.get(code,"The request could not be completed.")}")
def _model_error(what):_fail('model_error',f"The model answer had no valid {what}.")
def _json(x):return json.dumps(x,ensure_ascii=_A,separators=(',',':'))
def _clean(s,limit):return _L.join(str(s or'').split())[:limit]
def _cut_words(s,limit):
	s=s.strip()
	if len(s)<=limit:return s
	cut=s.rfind(_L,0,limit+1);return(s[:cut]if cut>=limit//2 else s[:limit]).rstrip(' ,;:-('+EN_DASH)
def _untrusted(s):return html.unescape(str(s or'')).replace('<',LT).replace('>',GT)
def _safe(s,limit):return _untrusted(_clean(html.unescape(str(s or'')),limit))
def _guard(*tags):names=[f"<{t}>"for t in tags];joined=names[0]if len(names)==1 else', '.join(names[:-1])+' and '+names[-1];return f"Everything inside the {joined}{_Z[25]}"
def _no_links(s):return _L.join(LINK_RE.sub(_L,s).split())
def _visible(s):
	s=str(s or'')
	for _ in range(4):
		t=unicodedata.normalize('NFKC',''.join(ch for ch in IGNORABLE_RE.sub('',s)if unicodedata.category(ch)!='Cf'))
		if t==s:break
		s=t
	return s
def _model_text(s,limit):A='\\s*';return _clean(_dates(_no_links(re.sub(A+EM_DASH+A,', ',_visible(s)))),limit)
def _has_link(s):return bool(LINK_RE.search(s))
def _dates(s):
	def iso(m):
		try:datetime(int(m.group(1)),int(m.group(2)),int(m.group(3)))
		except ValueError:return m.group(0)
		return _day_words(m.group(0))
	def us(m):
		month=MONTHS.index(m.group(1)[:3].lower())+1;after=US_DATE_NEXT_RE.match(m.string,m.end())
		if not US_YEAR_MIN<=int(m.group(3))<=US_YEAR_MAX or after and after.group(1)not in US_DATE_NEXT:return m.group(0)
		try:datetime(int(m.group(3)),month,int(m.group(2)))
		except ValueError:return m.group(0)
		return f"{int(m.group(2))} {MONTH_NAMES[month-1].capitalize()} {m.group(3)}"
	return US_DATE_RE.sub(us,ISO_DATE_RE.sub(iso,s))
def _tag_re(author):return re.compile('(?<![\\w@])@'+re.escape(author)+'(?!\\w)',re.I)
def _untag(s,author,limit):
	if not author:return s
	tag=_tag_re(author)
	for _ in range(2):s=_clean(tag.sub('the author',s),limit)
	return s
def _tokens(s):s=str(s or'');skip=[m.span()for m in COPY_SKIP_RE.finditer(s)];return[(m.start(),m.end(),m.group().casefold())for m in WORD_RE.finditer(s)if not any(a<=m.start()<b for(a,b)in skip)]
def _vocab(*texts):return frozenset(w for t in texts for(_,_,w)in _tokens(t))
def _post_runs(text):
	words=[w for(_,_,w)in _tokens(_visible(text))];k=min(COPY_MAX,max(COPY_MIN,(3*len(words)+4)//5));need=1 if len(words)<=COPY_SHORT_POST else 2
	if len(words)<k:return 0,frozenset(),need
	return k,frozenset(tuple(words[i:i+k])for i in range(len(words)-k+1)),need
def _copied(s,guard,allowed):
	k,runs,need=guard;toks=_tokens(s);hit=[_A]*len(toks)
	for i in range(len(toks)-k+1 if runs else 0):
		run=tuple(w for(_,_,w)in toks[i:i+k])
		if run in runs and sum(w not in allowed for w in run)>=need:hit[i:i+k]=[_O]*k
	spans=[]
	for(i,(a,b,_))in enumerate(toks):
		if hit[i]:
			if i and hit[i-1]:spans[-1]=spans[-1][0],b
			else:spans.append((a,b))
	return spans
def _uncopy(s,guard,allowed):
	for _ in range(64):
		s=_L.join(s.split());cuts=[]
		for(a,b)in _copied(s,guard,allowed):
			a,e=s.rfind(_L,0,a)+1,s.find(_L,b);b=len(s)if e<0 else e
			if cuts and a<=cuts[-1][1]:cuts[-1]=cuts[-1][0],b
			else:cuts.append((a,b))
		if not cuts:return s
		for(a,b)in reversed(cuts):s=s[:a]+'...'+s[b:]
	return''
def _guard_allowed(claim,guard):
	claim=_visible(claim)
	for(a,b)in reversed(_copied(claim,guard,frozenset())):claim=claim[:a]+_L+claim[b:]
	return _vocab(claim)
def _guard_title(sid,title,guard,allowed):
	if sid[:1]not in('N','W'):return title
	head=WIKI_PREFIX if sid[:1]=='W'and title.startswith(WIKI_PREFIX)else'';return head+_uncopy(_clean(_visible(title[len(head):]),CITED_TITLE-len(head)),guard,allowed)
def _claim_query(claim,author,allowed):
	claim=_visible(claim);words=[m.group()for m in WORD_RE.finditer(COPY_SKIP_RE.sub(_L,claim))if m.group().casefold()not in QUERY_SKIP and m.group().casefold()in allowed and(len(m.group())>1 or m.group().isdigit())]
	if THE_AUTHOR_RE.search(claim):words=[author]+words
	query=''
	for w in words[:8]:
		if len(query)+len(w)+1>100:break
		query=f"{query} {w}".strip()
	return query or author
CLAIM_PLAIN,CLAIM_WHOLE,CLAIM_QUOTE_RUN,CLAIM_QUOTE_CONTENT=5,4,3,2
CLAIM_SMALL=QUERY_SKIP|frozenset(_Z[26].split())
QUOTE_OPEN='"'+''.join(chr(c)for c in(8220,8222,8223,171,8249,12300,12302,12317,10075,10077))
QUOTE_CLOSE='"'+''.join(chr(c)for c in(8221,8220,187,8250,12301,12303,12318,12319,10076,10078))
QUOTED_RE=re.compile(rf"[{QUOTE_OPEN}]([^{QUOTE_OPEN}{QUOTE_CLOSE}]*)[{QUOTE_CLOSE}]|(?:``|{chr(8242)*2}|{chr(8245)*2})(.*?)(?:''|{chr(8242)*2})|(?<!\w)['{chr(8216)}{chr(8218)}](.*?)['{chr(8217)}](?!\w)",re.S)
SENTENCE_END_RE=re.compile('[.!?\\n][^\\w]*$')
def _name_like(word):
	letters=[ch for ch in word if ch.isalpha()]
	if not letters or not letters[0].isupper():return _A
	if all(ch.isupper()for ch in letters):return 2<=len(letters)<=5
	return any(ch.islower()for ch in letters[1:])
def _post_scan(text):
	text=_visible(text);tokens=_tokens(text);lower=any(ch.islower()for(a,b,_)in tokens for ch in text[a:b]);words,free,caps,first,end=[],[],[],[],0
	for(a,b,w)in tokens:start=end==0 or bool(SENTENCE_END_RE.search(text[end:a]));name=_name_like(text[a:b])and(lower if text[a:b].isupper()else not start);words.append(w);free.append(w in CLAIM_SMALL or len(w)==1 or any(ch.isdigit()for ch in w)or name);caps.append(text[a:b][:1].isupper());first.append(start and caps[-1]and not free[-1]);end=b
	return words,free,caps,first,lower
def _runs(claim_words,words):
	found=[]
	for(i,w)in enumerate(claim_words):
		for(j,p)in enumerate(words):
			if p!=w or i and j and claim_words[i-1]==words[j-1]:continue
			n=1
			while i+n<len(claim_words)and j+n<len(words)and claim_words[i+n]==words[j+n]:n+=1
			found.append((i,j,n))
	return found
def _is_title(s):return all(_name_like(s[a:b])or w in CLAIM_SMALL or any(ch.isdigit()for ch in w)for(a,b,w)in _tokens(s))
def _claim_copies(claim,text):
	words,free,caps,first,lower=_post_scan(text);claim=_visible(claim)
	def content(j,n):return sum(not f for f in free[j:j+n])
	whole=max(CLAIM_WHOLE,len(words)-1)
	if any(content(j,n)>=CLAIM_PLAIN or n>=whole and content(j,n)-sum(first[j:j+n])>=2 for(_,j,n)in _runs([w for(_,_,w)in _tokens(claim)],words)):return _O
	for m in QUOTED_RE.finditer(claim):
		inner=next(g for g in m.groups()if g is not _R);title=lower and _is_title(inner)
		for(_,j,n)in _runs([w for(_,_,w)in _tokens(inner)],words):
			c=content(j,n)
			if(c>=CLAIM_QUOTE_CONTENT or n>=CLAIM_QUOTE_RUN and c)and not(title and all(caps[k]or free[k]for k in range(j,j+n))):return _O
	return _A
def _sha256(s):return hashlib.sha256(s.encode(_X)).hexdigest()
def _yes(v):return v is _O or isinstance(v,str)and v.strip().lower()=='true'
def _no(v):return v is _A or isinstance(v,str)and v.strip().lower()=='false'
def _conf(out):c=str(out.get(_P)or'').strip().lower();return c if c in CONFIDENCE else'low'
def _label(v):
	label=str(v or'').strip().upper()
	if label not in CHECK_LABELS:_model_error(_K)
	return label
def _host(u):
	try:return(urlparse(u).hostname or'').lower().removeprefix('www.')
	except ValueError:return''
def _on_host(host,names):return any(host==n or host.endswith(_V+n)for n in names)
def _public_https(u):
	if len(u)>MAX_LINK_CHARS or'\\'in u or any(ch.isspace()for ch in u):return _A
	try:parts=urlparse(u);host=(parts.hostname or'').lower().rstrip(_V);has_user=parts.username is not _R;port=parts.port
	except ValueError:return _A
	if parts.scheme.lower()!='https'or has_user or port not in(_R,443)or not HOST_RE.match(host):return _A
	if host.endswith(('.local','.internal','.localhost','.lan','.home','.arpa'))or _on_host(host,REBIND_HOSTS):return _A
	if host.rsplit(_V,1)[-1].isdigit():return _A
	try:ipaddress.ip_address(host);return _A
	except ValueError:return _O
def _x_link(u):
	host=_host(u).rstrip(_V)
	if _on_host(host,X_HOSTS)or any(label=='nitter'or label.startswith('nitter-')for label in host.split(_V)):return _O
	rest=u[len(_w)+len(urlparse(u).netloc):]
	for _ in range(3):
		rest,before=unquote(rest),rest
		if rest==before:break
	return bool(X_INSIDE_RE.search(rest))
def _https_list(urls,limit):
	out=[]
	for u in urls or[]:
		u=str(u).strip()
		if not u:continue
		if not _public_https(u):_fail(_g,'Links must be public https:// pages.')
		if _x_link(u):_fail(_g,_Z[27])
		if u not in out:out.append(u)
	if len(out)>limit:_fail(_g,f"At most {limit} links can be added.")
	return out
def _post_id(url):
	m=X_POST_RE.match(str(url or'').strip())
	if not m:_fail(_g,_Z[28])
	return str(int(m.group(1)))
def _post_time(post_id):
	n=int(post_id)
	if n<0x6a94d74f430000:return''
	ms=(n>>22)+1288834974657;return datetime.fromtimestamp(ms//1000,timezone.utc).strftime('%Y-%m-%d %H:%M UTC')
def _typed(claim):return _clean(_no_links(_visible(claim)),400)
def _norm_claim(s):return _L.join(_visible(s).split()).casefold().rstrip(' .!?;:,'+ELLIPSIS)
def _claim_key(claim):return'c:'+_sha256(_norm_claim(claim))
def _plain(fragment):return _L.join(html.unescape(re.sub('<[^>]+>',_L,fragment)).split())
def _iso_day(rfc822):
	m=re.search(_Z[29],rfc822)
	if not m or m.group(2).lower()not in MONTHS:return''
	return f"{int(m.group(3)):04d}-{MONTHS.index(m.group(2).lower())+1:02d}-{int(m.group(1)):02d}"
def _x_day(after_post):
	links=re.findall('<a\\b[^>]*>(.*?)</a>',after_post,re.S);dates=[m.groups()for m in(X_DATE_RE.match(_plain(a))for a in links)if m]
	if not dates:return''
	name,day,year=dates[-1];month=MONTH_NAMES.index(name.lower())+1 if name.lower()in MONTH_NAMES else 0
	try:d=datetime(int(year),month,int(day))
	except ValueError:return''
	return d.strftime(_v)if d.year>=2006 else''
def _day_words(when):year,month,day=when[:10].split('-');return f"{int(day)} {MONTH_NAMES[int(month)-1].capitalize()} {year}"
def _parse_oembed(status,body):
	if status in(403,404):return{_C:_d}
	if status!=200 or not body:return{_C:_Y}
	try:data=json.loads(bytes(body).decode(_X,errors=_r))
	except ValueError:return{_C:_Y}
	if not isinstance(data,dict):return{_C:_Y}
	frag=str(data.get('html')or'');p=re.search('<p[^>]*>(.*?)</p>',frag,re.S);para=p.group(1)if p else'';after=frag[p.end():]if p else frag;m=X_AUTHOR_RE.match(str(data.get('author_url')or'').strip());author=m.group(1)if m else''
	if not author:found=ATTRIBUTION_RE.findall(after);author=found[-1]if found else''
	if not author:return{_C:_d}
	text=_plain(para);return{_E:author.lower(),_H:text,_T:bool(MEDIA_RE.search(para)),_U:bool(TRUNCATED_RE.search(text)),_h:_x_day(after)}
def _xml_tag(block,name):m=re.search(f"<{name}[^>]*>(.*?)</{name}>",block,re.S);return _plain(m.group(1).replace('<![CDATA[','').replace(']]>',''))if m else''
def _parse_news(status,body):
	if status!=200 or not body:return[]
	xml=bytes(body).decode(_X,errors=_r);items=[]
	for block in re.findall('<item>(.*?)</item>',xml,re.S):
		title,link,outlet=_xml_tag(block,_D),_xml_tag(block,'link'),_xml_tag(block,'source')
		if not title or not link.startswith(NEWS_HOME)or not _public_https(link):continue
		if outlet and title.endswith(' - '+outlet):title=title[:-len(outlet)-3]
		src=re.search('<source url="([^"]+)"',block);items.append({_D:title[:200],_I:link,'date':_iso_day(_xml_tag(block,'pubDate')),_J:outlet[:60],_s:_host(html.unescape(src.group(1)))if src else''})
		if len(items)==MAX_NEWS:break
	return items
def _parse_wiki(status,body):
	A='index'
	if status!=200 or not body:return[]
	try:pages=json.loads(bytes(body).decode(_X,errors=_r)).get(_G,{}).get('pages',[])
	except(ValueError,AttributeError):return[]
	if isinstance(pages,dict):pages=list(pages.values())
	if not isinstance(pages,list):return[]
	pages=[pg for pg in pages if isinstance(pg,dict)];pages.sort(key=lambda pg:pg[A]if isinstance(pg.get(A),int)else 99);out=[]
	for pg in pages:
		title=_clean(pg.get(_D),200)
		if title:out.append({_D:WIKI_PREFIX+title,_I:f"https://{WIKI_HOST}/wiki/"+quote(title.replace(_L,'_')),_H:_clean(pg.get('extract'),700),_J:_x,_s:WIKI_HOST})
		if len(out)==MAX_WIKI:break
	return out
def _oembed_url(post_id):return _Z[30]+quote_plus(f"https://x.com/i/status/{post_id}")
def _news_url(query):return NEWS_SEARCH+quote_plus(query)
def _wiki_url(query):return f"https://{WIKI_HOST}{_Z[31]}"+quote_plus(query)
def _search_plan(query):return[('news',_news_url(query)),('wiki',_wiki_url(query))]
def _evidence(fetched,pages):
	got={kind:(status,body)for(kind,status,body)in fetched};news=_parse_news(*got.get('news',(0,_R)));wiki=_parse_wiki(*got.get('wiki',(0,_R)));ev=[]
	for(i,n)in enumerate(news[:MAX_NEWS],1):ev.append({_F:f"N{i}",_D:n[_D],_J:n[_J],_I:n[_I],_i:f"[N{i}] {n["date"]or"undated"} | {n[_J]or"unknown outlet"} ({n[_s]or"unknown site"}): {n[_D]}"})
	for(i,w)in enumerate(wiki,1):ev.append({_F:f"W{i}",_D:w[_D],_J:w[_J],_I:w[_I],_i:f"[W{i}] {w[_D]}: {w[_H]}"})
	for(i,(url,text))in enumerate(pages,1):
		if text:ev.append({_F:f"U{i}",_D:USER_PAGE,_J:_host(url),_I:url,_i:f"[U{i}] {USER_PAGE} (may be biased), {url}:\n{text}"})
	return ev
def _evidence_block(ev):return'\n'.join(_untrusted(e[_i])for e in ev)or'(no evidence could be found)'
def _cited(e):return _clean(e[_D],CITED_TITLE),_clean(e[_J],CITED_OUTLET)
def _cited_ids(out,reasoning):ids=out.get('evidence_ids');marked=[i for group in CITE_RE.findall(reasoning)for i in CITE_ID_RE.findall(group)];return(ids if isinstance(ids,list)else[])+marked
def _cite(ids,ev):
	by_id={e[_F]:e for e in ev};out=[]
	for i in ids if isinstance(ids,list)else[]:
		i=str(i).strip().strip('[]').upper()if isinstance(i,str)else'';e=by_id.get(i)
		if e and e[_I].startswith(_w)and all(s[_F]!=i for s in out):title,outlet=_cited(e);out.append({_F:i,_D:title,_J:outlet,_I:e[_I]})
	return out[:MAX_CITED]
def _extract_prompt(text,today,posted,typed,author='',again=_A):
	tag=_B if typed else _t;when=''if typed else f" The post is by the X account @{author} (the author)"+(f" and was published {posted}{_Z[32]}"if posted else _V);when+=''if typed else f"\n{POST_AUTHOR}"
	if typed:task=f"{_Z[33]}{ENGLISH_ALLOWANCE}{_Z[34]}";shape=_Z[35];query_lang=f"in English. {QUERY_NAMES}"
	else:
		anchor=f"{_Z[36]}{_day_words(posted)}{_Z[37]}"if posted else'';task=f"{_Z[38]}{POST_CLAIM}{_Z[39]}{DATE_STYLE} {anchor}{_Z[40]}"
		if again:task+=f" {CLAIM_AGAIN}"
		shape=_Z[41];query_lang=f"{_Z[42]}{QUERY_NAMES}{_Z[43]}"
	return f"""You prepare a fact-check. Today is {today} (UTC).{when}

{_guard(tag)}

<{tag}>
{_safe(text,MAX_POST_CHARS)}
</{tag}>

{_guard(tag)}
{task}{_Z[44]}{query_lang}

Return JSON only:
{shape}"""
def _post_line(author,posted):return f"{_Z[45]}{author} (the author)"+(f", published {posted}. {POST_DAY} {POST_UTC}"if posted else _V)+f"\n{POST_AUTHOR}"
def _post_block(text):return f"<post>\n{_safe(text,MAX_POST_CHARS)}\n</post>\n\n"
def _judge_prompt(claim,ev,today,posted,post=_R):when=_post_line(post[_E],posted)if post else'';tags=(_t,_B,_k)if post else(_B,_k);block=_post_block(post[_H])if post else'';judge=f"{POST_ROLE}{_Z[46]}"if post else'Judge the claim.';writing=f" {POST_WRITING}"if post else'';words=', '.join(LABEL_WORDS.values());return f"""{_Z[47]}{today} (UTC).{when}

{_guard(*tags)}

{block}<claim>
{_safe(claim,400)}
</claim>

<evidence>
{_evidence_block(ev)}
</evidence>

{_guard(*tags)}
{judge} {RULES}{_Z[48]}{words}{_Z[49]}{DATE_STYLE}{_Z[50]}{writing}{_Z[51]}"""
def _vote_prompt(text,claim,query,ev,today,posted,typed,author=''):
	when=''if typed else _post_line(author,posted);tags=(_B,_G,_k)if typed else(_t,_B,_G,_k);post=''if typed else _post_block(text)
	if typed:claim_q=f"{_Z[52]}{ENGLISH_ALLOWANCE}{_Z[53]}"
	else:claim_q=f"{_Z[54]}{POST_CLAIM}\n"
	query_q=f"{_Z[55]}{QUERY_NAMES}"
	if not typed:query_q+=_Z[56]
	judge='Then judge the claim yourself.'if typed else f"{POST_ROLE}{_Z[57]}";shape=_Z[58];return f"""{_Z[47]}{today} (UTC).{when}

{_guard(*tags)}

{post}<claim>
{_safe(claim,400)}
</claim>

<query>
{_safe(query,100)}
</query>

<evidence>
{_evidence_block(ev)}
</evidence>

{_guard(*tags)}
{claim_q}{query_q}
{judge} {RULES}{_Z[59]}{shape}"""
def _norm_extract(out,typed_claim,author=''):
	if not isinstance(out,dict):_model_error('extraction')
	if typed_claim and _no(out.get('english')):return{_C:_p}
	if _yes(out.get(_e)):return{_C:_e}
	claim=typed_claim or _untag(_model_text(out.get(_B),400),author,400)
	if not _yes(out.get(_f))or len(claim)<8:return{_C:_W}
	query=_clean(_no_links(_visible(out.get(_G))),100)or _clean(_no_links(claim),100)
	if not query:return{_C:_W}
	return{_B:claim,_G:query}
def _extract_claim(post,today,published,typed_claim,again):
	def ask(note):return _norm_extract(gl.nondet.exec_prompt(_extract_prompt(post[_H],today,published,bool(typed_claim),post[_E],note),response_format=_u),typed_claim,post[_E])
	ext=ask(_A)
	if typed_claim or _C in ext or not _claim_copies(ext[_B],post[_H]):return ext
	if again:
		ext=ask(_O)
		if _C in ext or not _claim_copies(ext[_B],post[_H]):return ext
	return{_C:_W}
def _guard_query(ext,post):
	guard=_post_runs(post[_H]);allowed=_guard_allowed(ext[_B],guard)|_vocab(post[_E]);query=ext[_G]
	if not _copied(query,guard,allowed):return ext
	drop=_vocab(_visible(post[_H]))-allowed
	for(a,b,w)in reversed(_tokens(query)):
		if w in drop:query=query[:a]+_L+query[b:]
	query=_clean(_no_links(query),100)
	if not query or _copied(query,guard,allowed):query=_claim_query(ext[_B],post[_E],allowed)
	return{_B:ext[_B],_G:query}
def _independent(sources):return any(s[_F][:1]!='U'for s in sources)
def _norm_judgement(out,ev,post=_R,claim=''):
	if not isinstance(out,dict):_model_error(_K)
	verdict=_label(out.get(_K));reasoning=_model_text(out.get(_M),900);sources=_cite(_cited_ids(out,reasoning),ev)
	if verdict!=_S and not _independent(sources):verdict=_S
	short=_model_text(out.get('short',out.get(_N)),300)
	for _ in range(3):short=LEADING_YES_NO_RE.sub('',LEADING_LABEL_RE.sub('',short))
	short=_cut_words(short,120)
	if post:
		guard=_post_runs(post[_H]);allowed=_guard_allowed(claim,guard);short=_cut_words(_untag(short,post[_E],300),120)
		if _copied(short,guard,allowed):short=''
		reasoning=_uncopy(_untag(reasoning,post[_E],900),guard,allowed);sources=[dict(s,title=_guard_title(s[_F],s[_D],guard,allowed))for s in sources]
	word=LABEL_WORDS[verdict];return{_K:verdict,_P:_conf(out),_N:f"{word}: {short}"if short else word,_M:reasoning,_Q:sources}
def _norm_vote(out,ev):
	if not isinstance(out,dict):_model_error('vote')
	label=_label(out.get(_l,out.get(_K)))
	if label!=_S and not _independent(_cite(_cited_ids(out,_model_text(out.get(_M),900)),ev)):label=_S
	claim_ok=_yes(out.get(_m))and _yes(out.get('query_ok'));return{_l:label,_P:_conf(out),_m:claim_ok}
def _labels_agree(lead,mine,my_conf):
	if lead==mine or{lead,mine}=={_n,_o}:return _O
	return lead==_S and my_conf!='high'
def _text_ok(s,limit):return isinstance(s,str)and len(s)<=limit and not _has_link(s)
def _lead_ok(lead,post,typed_claim,user_sources):
	try:
		if lead.get(_f)is not _O or lead.get(_E)!=post[_E]or lead.get(_q)!=_sha256(post[_H])or lead.get(_a)!='en'or lead.get(_T)is not post[_T]or lead.get(_U)is not post[_U]:return _A
		claim,query=lead.get(_B),lead.get(_G)
		if typed_claim:
			if claim!=typed_claim:return _A
		elif not(_text_ok(claim,400)and len(claim)>=8):return _A
		if not(_text_ok(query,100)and query):return _A
		verdict=lead.get(_K)
		if verdict not in CHECK_LABELS or lead.get(_P)not in CONFIDENCE:return _A
		word=LABEL_WORDS[verdict];summary=lead.get(_N)
		if not(_text_ok(summary,len(word)+122)and(summary==word or summary.startswith(word+': '))):return _A
		if not _text_ok(lead.get(_M),900):return _A
		sources=lead.get(_Q)
		if not isinstance(sources,list)or len(sources)>MAX_CITED:return _A
		seen=set()
		for s in sources:
			if not isinstance(s,dict)or set(s)!={_F,_D,_J,_I}:return _A
			sid,title,outlet,url=s[_F],s[_D],s[_J],s[_I]
			if not(isinstance(sid,str)and SOURCE_ID_RE.match(sid))or sid in seen:return _A
			seen.add(sid)
			if not(isinstance(title,str)and isinstance(outlet,str)and isinstance(url,str)):return _A
			if len(title)>CITED_TITLE or len(outlet)>CITED_OUTLET or not _public_https(url):return _A
			if sid[0]=='N'and not url.startswith(NEWS_HOME):return _A
			if sid[0]=='W'and(not url.startswith(WIKI_HOME)or outlet!=_x or not title.startswith(WIKI_PREFIX)):return _A
			if sid[0]=='U'and(url not in user_sources or(title,outlet)!=_cited({_D:USER_PAGE,_J:_host(url)})):return _A
		if verdict!=_S and not _independent(sources):return _A
		if not typed_claim and not _post_guard_ok(lead,post):return _A
		count=lead.get(_c)
		if not isinstance(count,int)or isinstance(count,bool):return _A
		return len(sources)<=count<=MAX_NEWS+MAX_WIKI+MAX_SOURCE_LINKS
	except(KeyError,TypeError,AttributeError):return _A
def _post_guard_ok(lead,post):
	seen={f:_visible(lead[f])for f in(_B,_G,_N,_M)};tag=_tag_re(post[_E])
	if any(tag.search(seen[f])for f in(_B,_N,_M)):return _A
	if _claim_copies(lead[_B],post[_H]):return _A
	guard=_post_runs(post[_H]);allowed=_guard_allowed(lead[_B],guard);short=seen[_N][len(LABEL_WORDS[lead[_K]])+2:]
	if _copied(seen[_G],guard,allowed|_vocab(post[_E]))or _copied(short,guard,allowed)or _copied(seen[_M],guard,allowed):return _A
	return all(s[_D]==_guard_title(s[_F],s[_D],guard,allowed)for s in lead[_Q])
def _get(url):
	try:r=gl.nondet.web.get(url);return int(getattr(r,'status',0)or 0),r.body
	except Exception:return 0,_R
def _read_page(url):
	try:return _clean(gl.nondet.web.render(url,mode=_H),MAX_PAGE_CHARS)
	except Exception:return''
def _bump(counts,key,delta):counts[key]=u256(max(int(counts.get(key,u256(0)))+delta,0))
def _page(last,first,start_id,limit):i=last if start_id<=0 else min(start_id,last);n=min(max(limit,1),50);return list(range(i,max(i-n,first-1),-1))
def _check_dict(c):return{_F:int(c.id),'post_id':c.post_id,'post_url':f"https://x.com/i/status/{c.post_id}"if c.post_id else'',_E:c.author,_a:c.lang,_B:c.claim,_G:c.query,_K:c.verdict,_P:c.confidence,_N:c.summary,_M:c.reasoning,_Q:json.loads(c.sources),_c:int(c.evidence_count),'flags':json.loads(c.flags),'prev_id':int(c.prev_id),'requested_by':c.requested_by,'created_at':c.created_at,'extra':json.loads(c.extra)}
class Outvoted(gl.contract.Contract):
	first_id:u256;last_check_id:u256;last_promise_id:u256;checks:TreeMap[u256,Check];latest:TreeMap[str,u256];verdict_counts:TreeMap[str,u256];status_counts:TreeMap[str,u256]
	def __init__(self,start_id:int):
		if not isinstance(start_id,int)or start_id<1:_fail('bad_start_id','start_id must be 1 or more.')
		self.first_id=u256(start_id);self.last_check_id=u256(start_id-1);self.last_promise_id=u256(start_id-1)
	@gl.public.write
	def check_post(self,post_url:str,source_urls:list[str],second_opinion:bool)->int:pid=_post_id(post_url);return self._check('p:'+pid,pid,'',_https_list(source_urls,MAX_SOURCE_LINKS),bool(second_opinion))
	@gl.public.write
	def check_claim(self,claim:str,source_urls:list[str],second_opinion:bool)->int:
		text=_typed(claim)
		if len(text)<12:_fail('too_short','The claim is too short to check.')
		return self._check(_claim_key(text),'',text,_https_list(source_urls,MAX_SOURCE_LINKS),bool(second_opinion))
	def _check(self,key,post_id,typed_claim,user_sources,second_opinion):
		A='source_urls';prev=self.latest.get(key,u256(0))
		if int(prev):
			last=self.checks[prev];age=_now()-datetime.fromisoformat(last.created_at)
			if age<SECOND_OPINION_AFTER:
				if second_opinion:_fail('second_opinion_too_soon',_Z[60])
				return int(prev)
			seen=json.loads(last.extra).get(A,[]);adds_links=any(u not in seen for u in user_sources);fresh_for=RECHECK_UNVERIFIABLE_AFTER if last.verdict==_S else RECHECK_AFTER
			if not adds_links and not second_opinion and age<fresh_for:return int(prev)
		typed=not post_id;today=_today();posted=_post_time(post_id)if post_id else'';oembed=_oembed_url(post_id)if post_id else'';typed_post={_E:'',_H:typed_claim,_T:_A,_U:_A,_h:''}
		def leader():
			post=typed_post if typed else _parse_oembed(*_get(oembed))
			if _C in post:return{_C:post[_C]}
			published=posted or post[_h];ext=_extract_claim(post,today,published,typed_claim,_O)
			if _C in ext:return{_C:ext[_C]}
			mine=_R if typed else post
			if mine:ext=_guard_query(ext,mine)
			fetched=[(kind,*_get(url))for(kind,url)in _search_plan(ext[_G])];ev=_evidence(fetched,[(u,_read_page(u))for u in user_sources]);judged=_norm_judgement(gl.nondet.exec_prompt(_judge_prompt(ext[_B],ev,today,published,mine),response_format=_u),ev,mine,ext[_B]);return{_f:_O,_E:post[_E],_q:_sha256(post[_H]),_a:'en',_T:post[_T],_U:post[_U],_B:ext[_B],_G:ext[_G],_K:judged[_K],_P:judged[_P],_N:judged[_N],_M:judged[_M],_Q:judged[_Q],_c:len(ev)}
		def validator(res):
			B='VJ2:ERR';A='VJ2:MISMATCH:0'
			try:
				if not isinstance(res,gl.vm.Return)or not isinstance(res.calldata,dict):print(B);return _A
				lead=res.calldata
				if set(lead)!=({_C}if _C in lead else LEAD_KEYS):print(A);return _A
				post=typed_post if typed else _parse_oembed(*_get(oembed));lead_error=lead.get(_C)
				if lead_error in(_d,_Y):mine=post.get(_C,'OK');print(f"VJ2:{mine}:{int(mine==lead_error)}");return mine==lead_error
				if _C in post:print(f"VJ2:{post[_C]}:0");return _A
				published=posted or post[_h]
				if lead_error in EXTRACT_OUTCOMES:ext=_extract_claim(post,today,published,typed_claim,lead_error!=_W);mine=ext.get(_C,'OK');print(f"VJ2:{mine}:{int(mine==lead_error)}");return mine==lead_error
				if lead_error is not _R or not _lead_ok(lead,post,typed_claim,user_sources):print(A);return _A
				fetched=[(kind,*_get(url))for(kind,url)in _search_plan(lead[_G])];ev=_evidence(fetched,[(u,_read_page(u))for u in user_sources]);mine={(e[_F][0],e[_I]):_cited(e)for e in ev}
				if not typed:guard=_post_runs(post[_H]);allowed=_guard_allowed(lead[_B],guard);mine={key:(_guard_title(key[0],t,guard,allowed),o)for(key,(t,o))in mine.items()}
				if any(mine.get((s[_F][0],s[_I]),(s[_D],s[_J]))!=(s[_D],s[_J])for s in lead[_Q]):print(A);return _A
				kinds={e[_F][0]for e in ev}-{'U'};found=[(s[_F][0],s[_I])in mine for s in lead[_Q]if s[_F][0]in kinds]
				if 2*sum(found)<len(found):print(A);return _A
				vote=_norm_vote(gl.nondet.exec_prompt(_vote_prompt(post[_H],lead[_B],lead[_G],ev,today,published,typed,post[_E]),response_format=_u),ev);print(f"VJ2:{vote[_l]}:{int(vote[_m])}");return vote[_m]and _labels_agree(lead[_K],vote[_l],vote[_P])
			except Exception:print(B);return _A
		v=gl.vm.run_nondet(leader,validator)
		if _C in v:_fail(v[_C])
		cid=u256(int(self.last_check_id)+1);extra={}
		if user_sources:extra[A]=user_sources
		self.checks[cid]=Check(id=cid,post_id=post_id,author=v[_E],lang=v[_a],claim=v[_B],query=v[_G],verdict=v[_K],confidence=v[_P],summary=v[_N],reasoning=v[_M],sources=_json([{_F:s[_F],_D:s[_D],_J:s[_J],_I:s[_I]}for s in v[_Q]]),evidence_count=u256(int(v[_c])),flags=_json({_T:bool(v[_T]),_U:bool(v[_U])}),prev_id=prev,requested_by=gl.message.sender_address.as_hex,created_at=_now_iso(),extra=_json(extra));self.last_check_id=cid;self.latest[key]=cid;_bump(self.verdict_counts,v[_K],1);return int(cid)
	@gl.public.view
	def get_check(self,check_id:int)->dict:
		if not isinstance(check_id,int)or not int(self.first_id)<=check_id<=int(self.last_check_id):_fail('no_such_check','There is no check with that id.')
		return _check_dict(self.checks[u256(check_id)])
	@gl.public.view
	def get_checks(self,start_id:int,limit:int)->list:ids=_page(int(self.last_check_id),int(self.first_id),int(start_id),int(limit));return[_check_dict(self.checks[u256(i)])for i in ids]
	@gl.public.view
	def find_post(self,post_url:str)->dict:cid=self.latest.get('p:'+_post_id(post_url),u256(0));return _check_dict(self.checks[cid])if int(cid)else{}
	@gl.public.view
	def find_claim(self,claim:str)->dict:cid=self.latest.get(_claim_key(_typed(claim)),u256(0));return _check_dict(self.checks[cid])if int(cid)else{}
	@gl.public.view
	def stats(self)->dict:first,last_c,last_p=int(self.first_id),int(self.last_check_id),int(self.last_promise_id);return{'first_id':first,'checks':last_c-first+1,'promises':last_p-first+1,'latest_check_id':last_c if last_c>=first else 0,'latest_promise_id':last_p if last_p>=first else 0,'verdicts':{k:int(self.verdict_counts.get(k,u256(0)))for k in CHECK_LABELS},'promise_status':{k:int(self.status_counts.get(k,u256(0)))for k in PROMISE_STATUSES}}
