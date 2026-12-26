"""仅替换通用模板的单选题题干，给“蓦然”原生下着重号，保留“回首”作对照。"""
from pathlib import Path
import sys
from xml.dom import minidom
import zipfile

source, target, stem = sys.argv[1:]
W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
with zipfile.ZipFile(source) as template, zipfile.ZipFile(Path(target), "w") as output:
    doc = minidom.parseString(template.read("word/document.xml"))
    body = doc.getElementsByTagNameNS(W, "body")[0]
    paragraphs = [p for p in body.childNodes if p.localName == "p"]
    lines = ["".join(n.firstChild.data for n in p.getElementsByTagNameNS(W, "t") if n.firstChild)
             for p in paragraphs]
    if lines[0] != "【单选题】" or not lines[6].startswith("答案") or not lines[8].startswith("解析"):
        raise ValueError("通用模板首题结构变化")
    for p in paragraphs[9:]:
        body.removeChild(p)
    question = paragraphs[1]
    for child in list(question.childNodes):
        if child.localName != "pPr":
            question.removeChild(child)
    for text in ("1. " + stem, "蓦然", "回首"):
        run = doc.createElementNS(W, "w:r")
        if text == "蓦然":
            props = doc.createElementNS(W, "w:rPr")
            point = doc.createElementNS(W, "w:em")
            point.setAttributeNS(W, "w:val", "underDot")
            props.appendChild(point)
            run.appendChild(props)
        t = doc.createElementNS(W, "w:t")
        t.appendChild(doc.createTextNode(text))
        run.appendChild(t)
        question.appendChild(run)
    for entry in template.infolist():
        data = doc.toxml(encoding="utf-8") if entry.filename == "word/document.xml" else template.read(entry)
        output.writestr(entry, data)
