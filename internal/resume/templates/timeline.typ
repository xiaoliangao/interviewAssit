// 版式参照 liweitianux/resume（LPPL 1.3c）。
#set page(paper: "a4", margin: (x: (43pt, 43pt, 35pt).at(density), top: (40pt, 40pt, 35pt).at(density), bottom: (46pt, 46pt, 39pt).at(density)))
#set text(font: serif, size: (10.7pt, 10.7pt, 10.4pt).at(density), lang: "zh", region: "CN", top-edge: "ascender", bottom-edge: "descender", fallback: false, ligatures: false, kerning: false)
#set par(leading: (4pt, 3.5pt, 3.1pt).at(density), spacing: 0pt)
#let navy = rgb("#191970")
#let date-width = 73pt
#let group-gap = (20.5pt, 17pt, 14pt).at(density)
#let row-gap = (7pt, 6.5pt, 6pt).at(density)

#let heading(label) = block(width: 100%, above: 0pt, below: (11pt, 9pt, 8pt).at(density), sticky: true)[
  #text(size: (14.4pt, 14.4pt, 13.6pt).at(density), fill: navy, label)
  #v(2pt)
  #line(length: 100%, stroke: 0.55pt + black)
]
#let date-pair(entry) = words((entry.end, entry.start), linebreak())
#let date-layout(date, details, title: [], with-rule: true) = block(width: 100%, above: 0pt, below: 0pt,
  layout(size => {
    let date-inset = 8pt
    let title-inset = 5pt
    grid(
      columns: (date-width, 1fr),
      align: (right, left),
      inset: (cell, row) => if cell == 0 { (right: date-inset) } else { (left: title-inset) },
      ..if with-rule { (grid.vline(x: 1, stroke: 0.38pt + black),) } else { () },
      align-entry-date(text(size: 10pt, date), title, date-width - date-inset, size.width - date-width - title-inset),
      title + details,
    )
  })
)
#let group(label, entries, pick-content, pick-date: date-pair, with-rule: true) = if entries.len() > 0 {
  heading(label)
  for (index, entry) in entries.enumerate() {
    if index > 0 { v(row-gap) }
    let (title, details) = pick-content(entry)
    date-layout(pick-date(entry), details, title: title, with-rule: with-rule)
  }
  v(group-gap)
}
#let experience(entry) = (
  block(above: 0pt, below: 4pt, sticky: true, title-and-detail(entry, [ • ])),
  plain-note(entry.note) + item-list(entry.items, text(fill: navy, [›]), 20pt, (4.2pt, 3.8pt, 3.4pt).at(density)),
)

#block(above: 0pt, below: 8pt, text(size: (17pt, 17pt, 16pt).at(density), fill: navy, literal(data.name)))
#block(above: 0pt, below: 12pt, text(size: 12pt, literal(data.intent)))
#block(above: 0pt, below: 0pt)[
  #text(size: 10pt, contact("phone", data.phone))
  #if data.phone != "" and (data.email != "" or data.github != "") { h(13pt) }
  #text(size: 8.9pt, font: mono, fill: navy, contact-words((("email", data.email), ("", data.github)), h(14pt)))
]
#v(15pt)
#summary(data.summary)
#group("教育背景", data.education, e => (
  block(above: 0pt, below: 4pt, strong(literal(e.title)) + if e.detail != "" { [ • ] + literal(e.detail) }),
  block(above: 0pt, below: 0pt, words((e.degree, e.note), [ • ])) + item-list(e.items, text(fill: navy, [›]), 16pt, 3pt),
))
#group("实习经历", data.work, experience)
#group("项目经历", data.projects, experience)
#group("竞赛获奖", data.awards, e => (
  title-and-detail(e, [，], title-style: it => it),
  plain-note(e.note) + item-list(e.items, text(fill: navy, [›]), 16pt, 3pt),
), pick-date: e => strong(date-pair(e)), with-rule: false)
#if data.skills.len() > 0 {
  heading("技术能力")
  date-layout([技能], skills(data.skills, [、]), with-rule: false)
}
