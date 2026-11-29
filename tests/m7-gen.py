# M7 test data, generated inside the unkernel guest (run with python3 after inkdos-setup). Folder: argv[1].
import os, sys, zipfile, wave, struct, math, shutil, subprocess
from PIL import Image

R = sys.argv[1]
def d(*p):
    x = os.path.join(R, *p); os.makedirs(x, exist_ok=True); return x

def mkpdf(path, texts, js=False):
    objs, n = {}, len(texts)
    kids = " ".join("%d 0 R" % (3 + i) for i in range(n))
    objs[1] = "<< /Type /Catalog /Pages 2 0 R" + (" /OpenAction << /S /JavaScript /JS (app.alert\\(1\\)) >>" if js else "") + " >>"
    objs[2] = "<< /Type /Pages /Kids [%s] /Count %d >>" % (kids, n)
    for i, t in enumerate(texts):
        pg, cs = 3 + i, 3 + n + i
        objs[pg] = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents %d 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>" % cs
        s = "BT /F1 12 Tf 20 100 Td (%s) Tj ET" % t
        objs[cs] = "<< /Length %d >>\nstream\n%s\nendstream" % (len(s), s)
    out, offs = b"%PDF-1.4\n", []
    for k in sorted(objs):
        offs.append(len(out)); out += ("%d 0 obj\n%s\nendobj\n" % (k, objs[k])).encode()
    x = len(out)
    out += ("xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)).encode()
    for o in offs: out += ("%010d 00000 n \n" % o).encode()
    out += ("trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, x)).encode()
    open(path, "wb").write(out)

def mkdocx(path):
    ct = ('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
          '<Default Extension="xml" ContentType="application/xml"/><Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/>'
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
          '<Override PartName="/word/vbaProject.bin" ContentType="application/vnd.ms-office.vbaProject"/></Types>')
    rels = ('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
    drels = ('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
             '<Relationship Id="rId1" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/>'
             '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="http://example.invalid/t.dotm" TargetMode="External"/></Relationships>')
    doc = '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>hello</w:t></w:r></w:p></w:body></w:document>'
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", ct); z.writestr("_rels/.rels", rels)
        z.writestr("word/document.xml", doc); z.writestr("word/_rels/document.xml.rels", drels)
        z.writestr("word/vbaProject.bin", b"\xd0\xcf\x11\xe0" + b"VBA" * 50)

# inkfinder folder: sizes, dupes, zip, images, video
f = d("fin"); d("fin", "sub")
open(os.path.join(f, "a.txt"), "w").write("hello\n" * 100)
open(os.path.join(f, "sub", "s.txt"), "w").write("sub file\n")
blob = os.urandom(300000)
open(os.path.join(f, "dup1.bin"), "wb").write(blob); open(os.path.join(f, "dup2.bin"), "wb").write(blob)
Image.new("RGB", (64, 48), (200, 30, 30)).save(os.path.join(f, "a.png"))
Image.new("RGB", (80, 60), (30, 30, 200)).save(os.path.join(f, "b.png"))
with wave.open(os.path.join(f, "tone.wav"), "wb") as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(8000)
    w.writeframes(b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * 440 * i / 8000))) for i in range(8000)))

# unzip folder: holds only the zip made by "zip arch" (copied there by the test)
d("uz")
# inkclean: PDFs with JavaScript / OpenAction
c = d("clean"); mkpdf(os.path.join(c, "js1.pdf"), ["one"], js=True); mkpdf(os.path.join(c, "plain.pdf"), ["two"])
# inksec: docx with macro + external link, zip and 7z with an executable, loose exe, PDF with JS
s = d("sec"); mkdocx(os.path.join(s, "doc.docx"))
with zipfile.ZipFile(os.path.join(s, "risky.zip"), "w") as z:
    z.writestr("readme.txt", "x"); z.writestr("invoice.pdf.exe", b"MZ")
open(os.path.join(s, "run.exe"), "wb").write(b"MZ")
x7 = d("sec7"); open(os.path.join(x7, "tool.exe"), "wb").write(b"MZ")
r = subprocess.run(["7z", "a", os.path.join(s, "risky.7z"), os.path.join(x7, "tool.exe")], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
print("7z a exit", r.returncode)
p = d("secpdf"); mkpdf(os.path.join(p, "js2.pdf"), ["three"], js=True)
# inkmedia (through inkmenu): two PDFs to merge, 1 + 2 pages
m = d("pdf"); mkpdf(os.path.join(m, "a.pdf"), ["a1"]); mkpdf(os.path.join(m, "b.pdf"), ["b1", "b2"])
print("generated under", R)
