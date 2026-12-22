#!/usr/bin/env python3
"""Make forms.txt (the A64 instruction forms the JIT fuzzer draws from) from LLVM's AArch64 tables.

  git clone --depth 1 --filter=blob:none --sparse -b llvmorg-18.1.3 https://github.com/llvm/llvm-project && cd llvm-project
  git sparse-checkout set --no-cone '/llvm/lib/Target/AArch64/*.td' '/llvm/include/**/*.td'
  cd llvm/lib/Target/AArch64 && llvm-tblgen -I ../../../include -I . AArch64.td --dump-json -o a64.json
  make-forms.py a64.json > forms.txt

One line per form: NAME VALUE MASK (hex; MASK has a 1 for every fixed bit). SVE and SME (op0 = 000x, 0010) are left
out. MRS, MSR and SYS have one LLVM form for all system registers, so the ones an EL0 program can use are added here.
"""
import json, sys

j = json.load(open(sys.argv[1]))
rows = {}
for n in j['!instanceof']['Instruction']:
    r = j[n]
    if r.get('isPseudo') or r.get('isCodeGenOnly') or r.get('Namespace') != 'AArch64' or r.get('Size') != 4 or 'Inst' not in r:
        continue
    m = v = 0
    for i, b in enumerate(r['Inst']):
        if b in (0, 1):
            m |= 1 << i
            v |= b << i
    if m >> 25 & 15 == 15 and v >> 25 & 15 < 4 or n in ('MRS', 'MSR', 'SYSxt', 'SYSLxt'):
        continue
    if (v, m) not in rows or n < rows[v, m]:
        rows[v, m] = n
def sysr(name, l, op0, op1, crn, crm, op2):
    rows[0xd5000000 | l << 21 | op0 << 19 | op1 << 16 | crn << 12 | crm << 8 | op2 << 5, 0xffffffe0] = name
for n, e in dict(TPIDR_EL0=(3, 3, 13, 0, 2), TPIDRRO_EL0=(3, 3, 13, 0, 3), NZCV=(3, 3, 4, 2, 0), FPCR=(3, 3, 4, 4, 0),
                 FPSR=(3, 3, 4, 4, 1), DCZID_EL0=(3, 3, 0, 0, 7), CTR_EL0=(3, 3, 0, 0, 1), CNTFRQ_EL0=(3, 3, 14, 0, 0),
                 CNTVCT_EL0=(3, 3, 14, 0, 2), MIDR_EL1=(3, 0, 0, 0, 0), MPIDR_EL1=(3, 0, 0, 0, 5), REVIDR_EL1=(3, 0, 0, 0, 6),
                 ID_AA64ISAR0_EL1=(3, 0, 0, 6, 0), ID_AA64PFR0_EL1=(3, 0, 0, 4, 0), DAIF=(3, 3, 4, 2, 1)).items():
    sysr('MRS_' + n, 1, *e)
    if n in ('TPIDR_EL0', 'NZCV', 'FPCR', 'FPSR', 'TPIDRRO_EL0'):
        sysr('MSR_' + n, 0, *e)
for n, e in dict(DC_ZVA=4, IC_IVAU=5, DC_CVAC=10, DC_CVAU=11, DC_CVAP=12, DC_CIVAC=14).items():
    sysr(n, 0, 1, 3, 7, e, 1)
print('# made by make-forms.py from LLVM llvmorg-18.1.3 (llvm/lib/Target/AArch64/*.td, Apache-2.0 WITH LLVM-exception)')
for (v, m), n in sorted(rows.items(), key=lambda x: x[1]):
    print(f'{n} {v:08x} {m:08x}')
