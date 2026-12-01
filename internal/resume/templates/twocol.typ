// 版式参照 Deedy-Resume-for-Chinese（Apache-2.0）。
#let margin = (35.4pt, 35.4pt, 28pt).at(density)
#let body-gray = rgb("#6a6a6a")
#let title-gray = rgb("#333333")
#set page(paper: "a4", margin: (x: margin, top: (17pt, 17pt, 13pt).at(density), bottom: (37pt, 37pt, 27pt).at(density)))
#set text(font: serif, fill: body-gray, size: (10pt, 10pt, 9.5pt).at(density), lang: "zh", region: "CN", top-edge: "ascender", bottom-edge: "descender", fallback: false, ligatures: false, kerning: false)
#set par(leading: (2pt, 1.25pt, 1pt).at(density), spacing: 0pt)

#let heading(label) = block(above: 0pt, below: (15pt, 9pt, 8pt).at(density), sticky: true,
  text(size: (16pt, 16pt, 15pt).at(density), label))
#let entry-title(body) = text(size: 12pt, weight: "bold", fill: title-gray, body)
#let secondary(body) = text(fill: rgb("#555555"), body)
#let entry-gap = (10pt, 6pt, 5pt).at(density)
#let group-gap = (17pt, 10pt, 8pt).at(density)
#let date-line(entry) = block(above: 0pt, below: 2pt, text(size: 9pt, fill: rgb("#666666"), range-text(entry)))

#align(center)[
  #block(above: 0pt, below: 5pt, text(size: (30pt, 30pt, 28pt).at(density), fill: black, literal(data.name)))
  #text(size: (10.75pt, 10.75pt, 10pt).at(density), contact-words((("", data.intent), ("phone", data.phone), ("email", data.email), ("", data.github)), [ | ] + h(2pt)))
]
#v(5pt)
#box(width: 100%, height: 0pt, place(dx: -margin, line(length: 595.28pt, stroke: 0.45pt + black)))
#v(13pt)
#summary(data.summary)

#let sidebar = {
  if data.education.len() > 0 {
    heading("教育经历")
    for entry in data.education {
      block(above: 0pt, below: 3pt, entry-title(literal(entry.title)))
      block(above: 0pt, below: 2pt, secondary(words((entry.degree, entry.detail), [，])))
      date-line(entry)
      if entry.note != "" { block(above: 0pt, below: 0pt, text(size: 9.8pt, literal(entry.note))) }
      item-list(entry.items, [•], 14pt, 0pt)
      v(entry-gap)
    }
  }
  if data.skills.len() > 0 {
    heading("技术能力")
    block(above: 0pt, below: 0pt, skills(data.skills, [ • ]))
    v(group-gap)
  }
  if data.awards.len() > 0 {
    heading("竞赛获奖")
    for entry in data.awards {
      block(above: 0pt, below: 2pt, entry-title(literal(entry.title)))
      secondary(plain-note(entry.detail, gap: 2pt) + plain-note(entry.degree))
      date-line(entry)
      plain-note(entry.note)
      item-list(entry.items, [•], 14pt, 0pt)
      v(entry-gap)
    }
  }
}
#let experience(label, entries) = if entries.len() > 0 {
  heading(label)
  for entry in entries {
    block(above: 0pt, below: 2pt, sticky: true,
      title-and-detail(entry, [ ], title-style: entry-title, detail-style: secondary))
    date-line(entry)
    plain-note(entry.note)
    item-list(entry.items, [•], 20pt, (1.75pt, 0pt, 0pt).at(density))
    v(entry-gap)
  }
}
#let main-column = {
  experience("实习经历", data.work)
  if data.work.len() > 0 and data.projects.len() > 0 { v(5pt) }
  experience("项目经历", data.projects)
}
#grid(
  columns: ((129pt, 129pt, 132pt).at(density), 1fr),
  column-gutter: 10pt,
  grid.cell(breakable: true, sidebar),
  grid.cell(breakable: true, main-column),
)
