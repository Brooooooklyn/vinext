#!/usr/bin/env python3
"""Throwaway experiment: workerd with kj's one-byte copy and fill loops as "rep movsb" / "rep stosb".

  python3 patch-binary.py [<original workerd> [<output>]] [--only=<address,...>] [--list]

Works only on workerd 1.20261217.1 for linux-x64 (SHA256 below) and never writes to its input.

Every site is a loop of one basic block, which clang made from kj::ArrayPtr::copyFrom() or fill() because the
release build has -disable-loop-idiom-all:
  copy:  mov (S,I),T ; mov T,disp(D,I) ; inc I ; cmp I,E ; jne head        fill:  movb $0,disp(D,I) ; inc I ; cmp I,E ; jne head
A loop has 13 to 17 bytes. That is too few for code that also saves what it changes, so the first 5 bytes become a
jump into a code cave: 4095 bytes of padding (long nops) in front of V8's page-aligned built-ins. The other bytes
become int3, so that a jump into the middle would stop the program instead of running half an instruction.

The code in the cave leaves every register, the flags and the memory as the loop did, so it is not needed to know
what is live after the loop:
  - rsi, rdi, rcx (and rax for a fill) are saved below the 128-byte red zone and restored
  - I = E, T = the last byte copied, flags of "cmp I,E"
  - it also starts right if I is not 0, and does nothing if I = E (the loop itself would run away: every caller
    tests for 0 first)
  - copies go byte by byte upwards, as in the loop, if the two ranges overlap (kj refuses that before the loop)
It relies on the direction flag being clear, as the ABI says.
"""
import hashlib, os, struct, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ORIGINAL = os.path.normpath(os.path.join(HERE, "../../harness/node_modules/workerd/bin/workerd"))
SHA256 = "2fd184b4c58d85c1379668be2e3bd8531ef4ea37a455cc1c56e293974618169e"
TEXT = 0x23C8000 - 0x23C7000  # virtual address minus file offset in the executable segment
CAVE, CAVE_END = 0x3C95010, 0x3C96000  # the padding is 0x3c95001..0x3c96000

# address of the loop, its bytes, source, destination, displacement, index, end, temporary byte (None: fill with 0), function
SITES = [
    (0x56578B7, "41c644050000 48ffc0 4839c3 75f2", None, "r13", 0, "rax", "rbx", None, "workerd::api::IcuDecoder::decode: fill, zeroes the output buffer"),
    (0x5657B16, "8a1408 4188140e 48ffc1 4939cc 75f1", "rax", "r14", 0, "rcx", "r12", "rdx", "workerd::api::IcuDecoder::decode: copy"),
    (0x3287AEC, "418a0c04 41880c06 48ffc0 4939c7 75f0", "r12", "r14", 0, "rax", "r15", "rcx", "workerd::api::(anonymous)::valueToBytes: copy"),
    (0x25E370E, "418a140c 881408 48ffc1 4839cb 75f1", "r12", "rax", 0, "rcx", "rbx", "rdx", "workerd::api::ByteQueue::drain: copy"),
    (0x54F97AD, "468a0c01 46880c00 49ffc0 4c39c2 75f0", "rcx", "rax", 0, "r8", "rdx", "r9", "workerd::api::(anonymous)::MemoryInputStream::tryReadSync: copy"),
    (0x6D6A771, "448a0437 44880432 48ffc6 4939f5 75f0", "rdi", "rdx", 0, "rsi", "r13", "r8", "kj::(anonymous)::AsyncTee::Buffer::consume: first copy"),
    (0x6D6A8C8, "418a4c0500 880c03 48ffc0 4939c7 75f0", "r13", "rbx", 0, "rax", "r15", "rcx", "kj::(anonymous)::AsyncTee::Buffer::consume: second copy"),
    (0x5500DEC, "8a140e 881408 48ffc1 4939cf 75f2", "rsi", "rax", 0, "rcx", "r15", "rdx", "workerd::api::ReadableStreamInternalController::read: copy"),
    (0x2DDF2A4, "418a0c06 41880c07 48ffc0 4939c5 75f0", "r14", "r15", 0, "rax", "r13", "rcx", "kj::(anonymous)::AsyncTee::pullLoop, inner lambda: copy"),
    (0x552E411, "478a3c1c 47883c19 49ffc3 4c39d9 75f0", "r12", "r9", 0, "r11", "rcx", "r15", "workerd::api::(anonymous)::AllReader::read<char> [resume]: copy"),
    (0x30D4E01, "408a3410 40883411 48ffc2 4939d6 75f0", "rax", "rcx", 0, "rdx", "r14", "rsi", "kj::(anonymous)::AsyncPipe::BlockedRead::writeImpl: copy"),
    (0x24C4D32, "41c6040700 48ffc0 4939c5 75f3", None, "r15", 0, "rax", "r13", None, "kj::_::rehash: fill, zeroes the new hash buckets"),
    (0x2B6B8EC, "418a140e 4188140c 48ffc1 4939cd 75f0", "r14", "r12", 0, "rcx", "r13", "rdx", "workerd::api::ReadableStreamInternalController::readAllText: copy"),
    (0x24DC82F, "43c6043400 49ffc6 4c39f3 75f3", None, "r12", 0, "r14", "rbx", None, "workerd::api::node::(anonymous)::decodeStringImpl: fill"),
    (0x31255A1, "418a0c07 41884c0500 48ffc0 4939c4 75ef", "r15", "r13", 0, "rax", "r12", "rcx", "workerd::jsg::stringifyHandle: copy"),
]

R = {n: i for i, n in enumerate("rax rcx rdx rbx rsp rbp rsi rdi r8 r9 r10 r11 r12 r13 r14 r15".split())}


# ---- a very small assembler ----
def modrm_mem(reg, base, index, disp):
    """REX bits and ModRM/SIB for disp(base,index,1)"""
    assert index != 4
    rex = (reg >> 3) << 2 | (index >> 3) << 1 | base >> 3
    sib = (index & 7) << 3 | base & 7
    if disp == 0 and base & 7 != 5: return rex, bytes([(reg & 7) << 3 | 4, sib])
    assert -128 <= disp < 128
    return rex, bytes([0x40 | (reg & 7) << 3 | 4, sib]) + struct.pack("b", disp)

def lea(dst, base, index, disp=0):
    rex, m = modrm_mem(R[dst], R[base], R[index], disp)
    return bytes([0x48 | rex, 0x8D]) + m

def byte_move(op, reg, base, index, disp):  # op 0x8a: load, 0x88: store
    rex, m = modrm_mem(R[reg], R[base], R[index], disp)
    if R[reg] in (4, 5, 6, 7): rex |= 0x40  # sil, dil and so on need a REX prefix
    return (bytes([0x40 | rex]) if rex else b"") + bytes([op]) + m

def fill_byte(base, index, disp, value):
    rex, m = modrm_mem(0, R[base], R[index], disp)
    return (bytes([0x40 | rex]) if rex else b"") + b"\xc6" + m + bytes([value])

def alu(op, src, dst):  # 0x89 mov, 0x29 sub, 0x01 add, 0x39 cmp: src is the reg field
    return bytes([0x48 | (R[src] >> 3) << 2 | R[dst] >> 3, op, 0xC0 | (R[src] & 7) << 3 | R[dst] & 7])

def inc(r): return bytes([0x48 | R[r] >> 3, 0xFF, 0xC0 | R[r] & 7])
def push(r): return (b"\x41" if R[r] > 7 else b"") + bytes([0x50 | R[r] & 7])
def pop(r): return (b"\x41" if R[r] > 7 else b"") + bytes([0x58 | R[r] & 7])


def original_loop(s, d, disp, i, e, t):
    """The loop that the table describes. It must be equal to the bytes in the table."""
    body = fill_byte(d, i, disp, 0) if t is None else byte_move(0x8A, t, s, i, 0) + byte_move(0x88, t, d, i, disp)
    body += inc(i) + alu(0x39, i, e)
    return body + bytes([0x75, 256 - len(body) - 2])


def set_count(i, e):
    if e == "rcx": return alu(0x29, i, "rcx")
    if i == "rcx": return b"\x48\xf7\xd9" + alu(0x01, e, "rcx")  # neg rcx ; add e,rcx
    return alu(0x89, e, "rcx") + alu(0x29, i, "rcx")


def replacement(s, d, disp, i, e, t):
    """Everything after the test for 0 and before the jump back."""
    saved = ["rsi", "rdi", "rcx"] if t else ["rax", "rdi", "rcx"]
    # What each step writes, what it reads, and its code. Any order in which no step destroys what a later one reads will do.
    steps = [("rdi", {d, i}, lea("rdi", d, i, disp)), ("rcx", {e, i}, set_count(i, e))]
    if t: steps.append(("rsi", {s, i}, lea("rsi", s, i)))
    else: steps.append(("rax", set(), b"\x31\xc0"))  # xor eax,eax
    order, left = [], steps
    while left:
        free = [x for x in left if not any(x[0] in y[1] for y in left if y is not x)]
        if not free: break
        order.append(free[0])
        left = [x for x in left if x is not free[0]]
    setup = b"".join(x[2] for x in order)
    if left:  # source in rdi and index in rsi: source + index -> rdi, destination + index -> rsi, then swap
        assert {x[0] for x in left} == {"rsi", "rdi"} and s == "rdi" and i == "rsi" and d not in ("rsi", "rdi", "rcx")
        setup += lea("rdi", s, i) + lea("rsi", d, i, disp) + b"\x48\x87\xfe"  # xchg rdi,rsi
    code = b"\x48\x8d\x64\x24\x80"  # lea -128(rsp),rsp
    code += b"".join(map(push, saved)) + setup + (b"\xf3\xa4" if t else b"\xf3\xaa")
    code += b"".join(map(pop, reversed(saved)))
    code += b"\x48\x8d\xa4\x24" + struct.pack("<i", 128)  # lea 128(rsp),rsp
    code += alu(0x89, e, i)
    if t:
        # T can be the low byte of the source, end or index register only if the loop read it after writing it: no site does
        assert t not in (s, d, i, e)
        code += byte_move(0x8A, t, s, e, -1)
    return code + alu(0x39, i, e)


def build(sites):
    """[(address, old bytes, new bytes, description)] for the sites and the cave"""
    at, out = CAVE, []
    for addr, old, s, d, disp, i, e, t, what in sites:
        old = bytes.fromhex(old)
        if old != original_loop(s, d, disp, i, e, t): sys.exit(f"{addr:#x}: the registers in the table don't match its bytes")
        body = replacement(s, d, disp, i, e, t)
        code = alu(0x39, i, e) + b"\x74" + bytes([len(body)]) + body  # cmp I,E ; je to the jump back
        end = addr + len(old)
        code += b"\xe9" + struct.pack("<i", end - (at + len(code) + 5))
        site = b"\xe9" + struct.pack("<i", at - (addr + 5))
        out.append((addr, old, site + b"\xcc" * (len(old) - 5), what))
        out.append((at, None, code, f"cave for {addr:#x}"))
        at = at + len(code) + 31 & ~31
    if at > CAVE_END: sys.exit("the code cave is too small")
    return out


def is_padding(data, start, length):
    """Whether the bytes are the assembler's padding: nops from the symbol before to the page of the built-ins."""
    lo, hi = 0x3C95001 - TEXT, CAVE_END - TEXT
    p, block = lo, data[lo:hi]
    q = 0
    while q < len(block):
        k = q
        while k < len(block) and block[k] == 0x66: k += 1
        for nop in (b"\x2e\x0f\x1f\x84\0\0\0\0\0", b"\x0f\x1f\x84\0\0\0\0\0", b"\x0f\x1f\x80\0\0\0\0", b"\x0f\x1f\x44\0\0", b"\x0f\x1f\x40\0", b"\x0f\x1f\0", b"\x90"):
            if block.startswith(nop, k): q = k + len(nop); break
        else: return False
    return lo <= start - TEXT and start - TEXT + length <= hi


def main():
    names = [a for a in sys.argv[1:] if not a.startswith("--")]
    options = dict((a[2:].split("=", 1) + [""])[:2] for a in sys.argv[1:] if a.startswith("--"))
    source = names[0] if names else ORIGINAL
    target = names[1] if len(names) > 1 else os.path.join(HERE, "workerd")
    sites = SITES
    if options.get("only"):
        only = {int(x, 16) for x in options["only"].split(",")}
        sites = [x for x in SITES if x[0] in only]
        if len(sites) != len(only): sys.exit("--only names an address that is not in the table")
    changes = build(sites)
    if "list" in options:
        for addr, old, new, what in changes: print(f"{addr:#x} {old.hex() if old else 'padding'} -> {new.hex()}  {what}")
        return
    data = bytearray(open(source, "rb").read())
    if hashlib.sha256(data).hexdigest() != SHA256: sys.exit(f"{source} is not the workerd that these addresses are for")
    for addr, old, new, what in changes:
        p = addr - TEXT
        if old is None:
            if not is_padding(data, addr, len(new)): sys.exit(f"{addr:#x}: no padding there")
        elif data[p : p + len(old)] != old: sys.exit(f"{addr:#x}: found {data[p:p+len(old)].hex()}, expected {old.hex()}")
        assert old is None or len(old) == len(new)
    for addr, _, new, _ in changes: data[addr - TEXT : addr - TEXT + len(new)] = new
    # A new file under another name, then a rename: an existing output is never written through a hard link.
    if os.path.exists(target) and os.path.samefile(source, target): sys.exit("the output is the input")
    temporary = f"{target}.{os.getpid()}"
    with open(temporary, "xb") as f: f.write(data)
    os.chmod(temporary, 0o755)
    os.replace(temporary, target)
    print(f"{target}: {len(sites)} loops replaced, SHA256 {hashlib.sha256(data).hexdigest()}")


if __name__ == "__main__": main()
