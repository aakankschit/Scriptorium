// The hero figure is drawn from two Gaussian peaks, like the sample paper.
const svg = (parent, name, attrs) => {
  const el = document.createElementNS("http://www.w3.org/2000/svg", name)
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value)
  parent.append(el)
}
const curves = document.querySelector(".curves")
const peak = (x, center) => Math.exp(-0.5 * ((x - center) / 43) ** 2)
const a = x => 93 * peak(x, 210)
const b = x => 74 * peak(x, 306)
for (const [value, color, alpha] of [[a, "#118f89", .35], [b, "#e17d43", .35], [x => a(x)+b(x), "#143d52", 0]]) {
  const points = Array.from({ length: 359 }, (_, i) => (32+i) + "," + (123-value(32+i)).toFixed(2))
  const d = "M" + points.join(" ")
  if (alpha) svg(curves,"path",{d:d+"V123H32Z",fill:color,opacity:alpha})
  svg(curves,"path",{d,stroke:color,"stroke-width":alpha?2:2.8,fill:"none"})
}
const waves = document.querySelector(".waves")
for (let i=0;i<35;i++) {
  const d = `M0 ${415+i*2.95} C215 ${410-i*4},310 ${485+i*2.2},540 ${320+i*3} S795 ${-42+i*6.5},990 ${87+i*7.7}`
  svg(waves, "path",{d,stroke:"currentColor","stroke-width":.95})
}

const download = document.querySelector(".download")
document.addEventListener("click", event => {
  if (!download.contains(event.target) || event.target.closest(".platforms a")) download.open = false
})
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && download.open) {
    download.open = false
    download.querySelector("summary").focus()
  }
})

const films = {
  journals: ["Switch journal layouts", "media/journal-layouts.mp4", "journal-formats"],
  agents: ["Choose a custom agent", "assets/agents.mp4", "custom-agents"],
  editing: ["Write with a live preview", "assets/editing.mp4", "app-renders"],
}
const cinema = document.getElementById("cinema")
const player = cinema.querySelector("video")
for (const button of document.querySelectorAll("[data-film]")) {
  button.addEventListener("click", () => {
    const key = button.dataset.film
    const [title, file, guide] = films[key]
    document.getElementById("film-title").textContent = title
    document.getElementById("film-guide").href = "guide/" + guide + ".html"
    document.getElementById("film-file").href = file
    player.poster = "assets/" + key + ".webp"
    player.src = file
    player.setAttribute("aria-label", title)
    cinema.showModal()
    player.play().catch(() => {}) // Native playback controls are always available.
  })
}
cinema.querySelector(".close-film").addEventListener("click", () => cinema.close())
cinema.addEventListener("click", e => { if (e.target === cinema) cinema.close() })
cinema.addEventListener("close", () => {
  player.pause()
  player.removeAttribute("src")
  player.load()
})

const roles = {
  critic: ["Read-only", "Checks the argument against the evidence and flags unsupported claims with line references.", "Which claims in my conclusion go beyond the results in Figure 1?"],
  drafter: ["Propose only", "Suggests revisions using your writing rules, outline and bibliography. You review edits before they land.", "Shorten the abstract to 150 words. Keep every numerical result and preserve the citation keys."],
  coder: ["Code blocks only in .qmd", "Works on analysis scripts and executable cells. Checks Python syntax and figure labels.", "Check the figure cells for duplicate labels. Show me the smallest change that fixes them."],
  reviewer: ["Propose only", "Reads coauthor comments alongside the passages they refer to and drafts a reply for your approval.", "Draft a response to this comment. Quote the revised sentence and tell the reviewer where to find it."],
  section: ["Three stages", "A critic plans the section, a drafter proposes prose and a critic checks the result. You approve the plan and draft.", "Plan the Results section around the two absorption bands. Flag missing measurements before drafting."],
  general: ["Your approval settings", "Answers questions about the open paper, with access to the selected text and current review comment.", "Where do I first define peak separation? Check that I use the same units throughout."],
}
function chooser(attr, select) {
  const group = document.querySelectorAll("[data-" + attr + "]")
  for (const button of group) button.addEventListener("click", () => {
    for (const item of group) item.setAttribute("aria-pressed", String(item === button))
    select(button.dataset[attr], button.textContent)
  })
}
const copyLabel = document.querySelector("#copy-prompt span")
const promptText = document.getElementById("prompt")
chooser("role", (key, title) => {
  const [guard, summary, prompt] = roles[key]
  document.getElementById("guard").textContent = guard
  document.getElementById("role-name").textContent = title
  document.getElementById("role-summary").textContent = summary
  promptText.textContent = prompt
  copyLabel.textContent = "Copy prompt"
})
document.getElementById("copy-prompt").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(promptText.textContent)
    copyLabel.textContent = "Copied"
  } catch {
    window.getSelection().selectAllChildren(promptText)
    copyLabel.textContent = "Text selected for copying"
  }
})
const formats = {
  "dd-journal": "Digital Discovery · Two columns with numbered sections, in Scriptorium’s RSC-style layout.",
  "preprint": "Preprint · The paper’s own single-column PDF with a full-width figure.",
  "jcim-journal": "Journal of Chemical Information and Modeling · Two columns with unnumbered headings.",
  "jctc-submission": "Journal of Chemical Theory and Computation · A double-spaced submission with numbered headings."
}
chooser("format", (key, title) => {
  const stem = "assets/papers/" + key
  const image = document.getElementById("paper-image")
  image.src = stem + ".webp"
  image.alt = title + " layout, page one"
  document.getElementById("layout-note").textContent = formats[key]
  for (const link of document.querySelectorAll(".paper-link")) link.href = stem + ".pdf"
})

// Wait for the mobile header to shrink before measuring an in-page anchor.
const menu = document.getElementById("navbarCollapse")
menu.querySelectorAll("a[href*='#']").forEach(link => {
  link.addEventListener("click", event => {
    const toggle = document.querySelector(".navbar-toggler")
    if (toggle.getAttribute("aria-expanded") !== "true") return
    event.preventDefault()
    event.stopPropagation()
    menu.addEventListener("hidden.bs.collapse", () => {
      history.pushState(null, "", link.hash)
      document.querySelector(link.hash).scrollIntoView({behavior:"instant"})
    }, {once:true})
    toggle.click()
  })
})
