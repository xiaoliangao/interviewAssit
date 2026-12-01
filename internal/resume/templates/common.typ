#let serif = ("Times New Roman",) + cjk-serif
#let sans = cjk-sans + serif
#let mono = (latin-mono,) + serif
#let project-font = ("Times New Roman",) + cjk-sans + cjk-serif

#let literal(value) = value.split("\n").map(piece => text(piece)).join(linebreak(), default: [])

#let words(values, separator) = {
  values.filter(value => value != "").map(literal).join(separator, default: [])
}

#let marked(uri, content) = if preview and uri != "" { link(uri, content) } else { content }

#let contact(key, value) = marked("cv://item/contact-" + key + "/0", literal(value))

#let contact-words(fields, separator) = fields.filter(pair => pair.at(1) != "").map(pair =>
  if pair.at(0) == "" { literal(pair.at(1)) } else { contact(pair.at(0), pair.at(1)) }
).join(separator, default: [])

#let item-text(item) = item.parts.map(part => marked(part.uri, literal(part.text))).join(default: [])

#let item-list(items, marker, indent, gap) = {
  for item in items {
    block(width: 100%, above: 0pt, below: gap)[
      #grid(
        columns: (indent, 1fr),
        align: (center, left),
        marked(item.markerUri, marker),
        item-text(item),
      )
    ]
  }
}

#let skills(items, separator) = items.map(item =>
  if item.markerUri == "" { item-text(item) }
  else { marked(item.markerUri, item-text(item)) }
).join(separator, default: [])

#let summary(items) = if items.len() > 0 {
  block(width: 100%, above: 0pt, below: 7pt, skills(items, linebreak()))
}

#let range-text(entry) = words((entry.start, entry.end), [ – ])

// 行盒会沿内容的首行基线对齐。空盒占满基线以下的高度后，剩余量就是首行基线的位置。
#let first-baseline(body, width) = {
  let content = box(width: width, body)
  let height = measure(content).height
  measure(content + box(width: 0pt, height: height, baseline: top)).height - height
}

#let align-entry-date(date, title, date-width, title-width) = {
  if date == [] or title == [] { return date }
  let title-baseline = first-baseline(title, title-width)
  if title-baseline == 0pt { return date }
  let offset = title-baseline - first-baseline(date, date-width)
  // 保留日期列原有的高度与行距，避免重新分页。
  text(baseline: offset, date)
}

#let title-and-detail(entry, separator, title-style: strong, detail-style: body => body, detail-first: false) = {
  let title = title-style(literal(entry.title))
  let secondary = detail-style(words((entry.degree, entry.detail), separator))
  if entry.title == "" { secondary }
  else if entry.degree == "" and entry.detail == "" { title }
  else if detail-first { secondary + separator + title }
  else { title + separator + secondary }
}

#let plain-note(value, gap: 0pt) = if value != "" {
  block(width: 100%, above: 0pt, below: gap, literal(value))
}
