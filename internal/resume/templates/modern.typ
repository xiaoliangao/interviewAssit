// 版式参照 geekplux/cv_resume（MIT）。
#set page(paper: "a4", margin: (x: (42pt, 42pt, 34pt).at(density), top: (44pt, 44pt, 40pt).at(density), bottom: (54pt, 54pt, 44pt).at(density)))
#set text(font: serif, size: (11pt, 11pt, 10.65pt).at(density), lang: "zh", region: "CN", top-edge: "ascender", bottom-edge: "descender", fallback: false, ligatures: false, kerning: false)
#set par(leading: (2.3pt, 1.6pt, 1.3pt).at(density), spacing: 0pt)
#let blue = rgb("#346ca3")
#let gray = rgb("#777777")
#let date-width = 61pt
#let gutter = 10pt
#let row-gap = (7pt, 6pt, 5.5pt).at(density)
#let group-gap = (12pt, 9pt, 7pt).at(density)
#let bullet = box(width: 5pt, height: 1em, place(center + horizon, dx: -3pt,
  circle(radius: 2pt, stroke: 0.65pt + rgb("#3872b2"))))

#let heading(label) = block(width: 100%, above: 0pt, below: (7pt, 6pt, 5pt).at(density), sticky: true,
  grid(columns: (date-width, 1fr), column-gutter: gutter, align: horizon,
    rect(width: 100%, height: 4.5pt, fill: blue, stroke: none),
    text(size: (14pt, 14pt, 13pt).at(density), fill: blue, label),
  )
)
#let date-cell(entry) = {
  if entry.start != "" and entry.end != "" {
    literal(entry.start) + [ –] + linebreak() + literal(entry.end)
  } else { range-text(entry) }
}
#let bold-title(body) = text(font: sans, weight: "bold", body)
#let project-title(body) = text(font: project-font, weight: "bold", body)
#let western-italic(body) = {
  show regex("[\\p{Latin}0-9]+(?:[ /+.#_-]+[\\p{Latin}0-9]+)*"): set text(style: "italic")
  body
}
#let part(entry, title) = block(width: 100%, above: 0pt, below: 0pt,
  layout(size => {
    let date = text(size: 10pt, date-cell(entry))
    grid(columns: (date-width, 1fr), column-gutter: gutter, align: (right, left),
      align-entry-date(date, title, date-width, size.width - date-width - gutter),
      {
        block(above: 0pt, below: 3pt, sticky: true, title)
        plain-note(entry.note)
        item-list(entry.items, bullet, 12pt, (2.1pt, 1.8pt, 1.5pt).at(density))
      },
    )
  })
)
#let group(label, entries, pick-title) = if entries.len() > 0 {
  heading(label)
  for (index, entry) in entries.enumerate() {
    if index > 0 { v(row-gap) }
    part(entry, pick-title(entry))
  }
  v(group-gap)
}

#grid(columns: (3fr, 2fr), align: (left + bottom, right + bottom),
  {
    block(above: 0pt, below: 13pt, text(size: (34pt, 34pt, 31pt).at(density), literal(data.name)))
    text(size: (17pt, 17pt, 16pt).at(density), fill: gray, western-italic(literal(data.intent)))
  },
  text(size: 10pt, style: "italic", fill: gray, (
    ("M ", "phone", data.phone), ("E ", "email", data.email), ("W ", "", data.github),
  ).filter(pair => pair.at(2) != "").map(pair => literal(pair.at(0)) +
    if pair.at(1) == "" { literal(pair.at(2)) } else { contact(pair.at(1), pair.at(2)) }
  ).join(linebreak(), default: [])),
)
#v((53pt, 41pt, 34pt).at(density))
#summary(data.summary)
#group("教育经历", data.education, e => {
  let other = words((e.title, e.detail), [, ])
  if e.degree == "" { other }
  else { bold-title(literal(e.degree)) + if other != [] { [, ] + other } }
})
#group("实习经历", data.work, e => title-and-detail(e, [, ], title-style: it => it, detail-style: bold-title, detail-first: true))
#group("项目经历", data.projects, e => title-and-detail(e, [, ], title-style: project-title, detail-style: western-italic))
#group("竞赛获奖", data.awards, e => title-and-detail(e, [，], title-style: it => it))
#if data.skills.len() > 0 {
  heading("技术能力")
  grid(columns: (date-width, 1fr), column-gutter: gutter, [], skills(data.skills, [、]))
}
