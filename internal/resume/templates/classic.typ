// 版式参照 hijiangtao/resume（MIT）。
#set page(paper: "a4", margin: (x: (50pt, 50pt, 43pt).at(density), top: (33pt, 33pt, 29pt).at(density), bottom: (46pt, 46pt, 39pt).at(density)))
#set text(font: serif, size: (11pt, 11pt, 10.65pt).at(density), lang: "zh", region: "CN", top-edge: "ascender", bottom-edge: "descender", fallback: false, ligatures: false, kerning: false)
#set par(leading: (2.7pt, 1.9pt, 1.5pt).at(density), spacing: 0pt)

#let group-gap = (8.5pt, 7pt, 6pt).at(density)
#let entry-gap = (6pt, 5pt, 4pt).at(density)
#let heading(label) = block(width: 100%, above: 0pt, below: (5pt, 4pt, 3pt).at(density), sticky: true)[
  #text(font: sans, size: (14pt, 14pt, 13.5pt).at(density), label)
  #v(1.6pt)
  #line(length: 100%, stroke: 0.45pt + black)
]
#let entry-title(entry, emphasize: true) = block(width: 100%, above: 0pt, below: 4pt, sticky: true,
  layout(size => {
    let detail = words((entry.detail, entry.degree), [，])
    let title = literal(entry.title)
    if emphasize { title = text(font: sans, weight: "bold", title) }
    if entry.title != "" and detail != [] { title += [，] }
    title += detail
    let date = range-text(entry)
    let gutter = 6pt
    let available = calc.max(0pt, size.width - gutter)
    let date-width = calc.min(measure(date).width, available)
    grid(columns: (1fr, auto), column-gutter: gutter, align: (left, right),
      title,
      align-entry-date(date, title, date-width, available - date-width),
    )
  })
)
#let group(label, entries, emphasize: true) = if entries.len() > 0 {
  heading(label)
  for (index, entry) in entries.enumerate() {
    if index > 0 { v(entry-gap) }
    entry-title(entry, emphasize: emphasize)
    plain-note(entry.note)
    item-list(entry.items, [•], 19pt, (3pt, 2.6pt, 2.3pt).at(density))
  }
  v(group-gap)
}

#align(center)[
  #block(above: 0pt, below: 7pt, text(size: (25pt, 25pt, 23pt).at(density), literal(data.name)))
  #text(font: sans, size: 10.1pt, contact-words((("phone", data.phone), ("email", data.email), ("", data.intent), ("", data.github)), [ · ]))
]
#v(14pt)
#summary(data.summary)
#group("教育背景", data.education)
#group("实习经历", data.work)
#group("项目经历", data.projects)
#group("竞赛获奖", data.awards, emphasize: false)
#if data.skills.len() > 0 {
  heading("技术能力")
  skills(data.skills, [、])
}
