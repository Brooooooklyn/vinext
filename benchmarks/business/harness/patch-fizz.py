#!/usr/bin/env python3
"""Experiment: patches React's edge server renderer in a finished Worker bundle, so that it joins the HTML as
strings and encodes it once per 16 KB, instead of calling TextEncoder.encode for every attribute and text.
    python3 harness/patch-fizz.py <bundle>/ssr/index.js"""
import re, sys
f = sys.argv[1]
s = open(f, encoding="utf-8").read()
old = re.compile(r"function P\(e,t\)\{if\(t\.byteLength===0\)\{.*?function F\(e,t\)\{return P\(e,t\),!0\}function I\(e\)\{M&&0<N&&\(e\.enqueue\(new Uint8Array\(M\.buffer,0,N\)\),M=null,N=0\)\}var ee=new TextEncoder;function L\(e\)\{return ee\.encode\(e\)\}function R\(e\)\{return ee\.encode\(e\)\}function z\(e\)\{return e\.byteLength\}", re.S)
new = ('var q$="";function P(e,t){q$+=t,q$.length>=16384&&(e.enqueue(ee.encode(q$)),q$="")}function F(e,t){return P(e,t),!0}'
       'function I(e){q$!==""&&(e.enqueue(ee.encode(q$)),q$=""),M=null,N=0}var ee=new TextEncoder;function L(e){return e}function R(e){return e}function z(e){return e.length}')
s, n = old.subn(lambda m: new, s)
assert n == 1, f"{n} places matched"
# Chunks that React kept as bytes elsewhere in the renderer.
a = s.index(new) + len(new)
# The size of the part before the first flush is summed up without that helper.
assert s.count("r+=n[i].byteLength;t===null") == 1
s = s.replace("r+=n[i].byteLength;t===null", "r+=n[i].length;t===null")
rest = s[a:a + 120000]
print("patched; other uses of byteLength after it:", [rest[max(0, m.start() - 60):m.start() + 20] for m in re.finditer(r"\.byteLength", rest)][:12])
open(f, "w", encoding="utf-8").write(s)
