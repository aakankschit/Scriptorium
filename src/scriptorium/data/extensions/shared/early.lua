-- What has to be settled before Quarto reads the document (at: pre-ast). Shared by
-- Scriptorium's journal formats, which say what they want under `scriptorium:` in the
-- metadata (formats.py writes it).
--
--   * In the two-column layout, a figure drawn wider than a column spans both
--     columns: it gets `fig-env="figure*"`, the attribute an author would write by
--     hand. A figure that already names its environment is left alone, and so is
--     every figure in the one-column layout.
--   * The reference list goes where the paper's `::: {#refs}` is (at the end, without
--     one), under the journal's own heading, so the paper's "References" heading
--     before it is dropped. Left to Quarto, the list would keep the paper's heading
--     and have the journal's switched off in the LaTeX.
--   * For a journal that does not number its sections, `@sec-methods` is written
--     "the Methods section", linked to the heading. Quarto would write "Section"
--     and a number that is not there.

local two_column = false
local column_in = 8.25 / 2.54
local bibliographies = {}
local before_bibliography = ""
local placed = false
local numbered = true
local numbered_si = false
local headings = {}   -- a heading's identifier -> what the heading says

local function text_of(value)
  return value and pandoc.utils.stringify(value) or ""
end

-- ---------------------------------------------------------------------------
-- The reference list
-- ---------------------------------------------------------------------------

-- The files BibTeX reads: the copies Scriptorium made safe for it when it prepared the
-- render (formats.py), else the paper's own.
local function read_bibliographies(meta)
  local value = (meta.scriptorium or {}).bibliography or meta.bibliography
  if not value then return end
  local items = (pandoc.utils.type(value) == "List") and value or { value }
  for _, item in ipairs(items) do
    -- BibTeX adds .bib itself
    local name = text_of(item):gsub("%.bib$", "")
    if name ~= "" then table.insert(bibliographies, name) end
  end
end

-- (`before-bibliography`: the command a layout wants given first, such as `balance`.)
local function bibliography_command()
  local before = before_bibliography ~= "" and "\\" .. before_bibliography .. "\n" or ""
  return pandoc.RawBlock("latex", before .. "\\bibliography{" .. table.concat(bibliographies, ",") .. "}")
end

local function place_references(blocks)
  if #bibliographies == 0 then return nil end
  local out, changed = pandoc.List(), false
  for _, block in ipairs(blocks) do
    if block.t == "Div" and block.identifier == "refs" then
      if #out > 0 and out[#out].t == "Header" then out:remove(#out) end
      out:insert(bibliography_command())
      placed, changed = true, true
    else
      out:insert(block)
    end
  end
  if changed then return out end
end

-- ---------------------------------------------------------------------------
-- Heading text and references to unnumbered sections
-- ---------------------------------------------------------------------------

local section = 0

local function prepare_heading(header)
  if header.level == 1 and not header.classes:includes("unnumbered") then
    section = section + 1
  end
  local words = header.content
  if #words >= 3 and words[1].t == "Str" and words[2].t == "Space" then
    local prefix, trailing_dot = words[1].text:gsub("%.$", "")
    local si_label = numbered_si and not header.classes:includes("unnumbered") and prefix:match("^S(%d.*)$")
    prefix = si_label or prefix
    local parts, depth = prefix:gsub("%d+", "#")
    -- One component per heading level. A lone integer could also be part
    -- of the title ("2026 update"), so require the actual section ordinal.
    if depth == header.level and parts == "#" .. string.rep(".#", depth - 1)
        and (si_label or depth > 1 or trailing_dot == 1 or prefix == tostring(section)) then
      words:remove(1)
      words:remove(1)
      header.content = words
    end
  end
  if header.identifier ~= "" then
    -- without footnotes: the heading's words are about to be repeated in the text
    headings[header.identifier] = header.content:walk({ Note = function() return {} end })
  end
  return header
end

-- `@sec-a` -> "the A section"; `[@sec-a; @sec-b]` -> "the A and B sections"; `@Sec-a`
-- (capital, for the start of a sentence) -> "The A section"; `[-@sec-a]`, which in a
-- numbered paper gives the bare number, -> "A". Anything else is left to Quarto.
local function section_by_name(cite)
  local links = pandoc.List()
  for _, citation in ipairs(cite.citations) do
    local id = citation.id:sub(1, 1):lower() .. citation.id:sub(2)
    if not id:match("^sec%-") or not headings[id] or #citation.prefix > 0 or #citation.suffix > 0 then
      return nil
    end
    links:insert(pandoc.Link(headings[id]:clone(), "#" .. id))
  end
  local first = cite.citations[1]
  local bare = first.mode == "SuppressAuthor"
  local out = pandoc.Inlines({})
  if not bare then
    out:extend({ pandoc.Str(first.id:sub(1, 1) == "S" and "The" or "the"), pandoc.Space() })
  end
  for i, link in ipairs(links) do
    if i > 1 and i == #links then
      out:extend({ pandoc.Space(), pandoc.Str("and"), pandoc.Space() })
    elseif i > 1 then
      out:extend({ pandoc.Str(","), pandoc.Space() })
    end
    out:insert(link)
  end
  if not bare then
    out:extend({ pandoc.Space(), pandoc.Str(#links > 1 and "sections" or "section") })
  end
  return out
end

-- ---------------------------------------------------------------------------
-- Figures wider than a column
-- ---------------------------------------------------------------------------

-- The width the image file itself asks for, in inches; nil when it cannot be read.
local function natural_width(src)
  local file = io.open(src, "rb")
  if not file then return nil end
  local data = file:read("a")
  file:close()
  if not (pandoc.image and pandoc.image.size) then return nil end   -- an older pandoc
  local ok, size = pcall(pandoc.image.size, data)
  if not ok or type(size) ~= "table" or not size.width then return nil end
  return size.width / (size.dpi_horz or 72)
end

local function widest_image(block)
  local widest = 0
  block:walk({
    Image = function(image)
      local width = natural_width(image.src)
      if width and width > widest then widest = width end
    end
  })
  return widest
end

-- `t` and `p` are the only places LaTeX can put a float that spans two columns.
local function span(attributes)
  attributes["fig-env"] = "figure*"
  if not attributes["fig-pos"] then attributes["fig-pos"] = "tp" end
end

-- A tenth over the column is still a one-column figure (LaTeX scales it to fit).
local function too_wide(block)
  return widest_image(block) > column_in * 1.1
end

return {
  {
    Meta = function(meta)
      local wanted = meta.scriptorium or {}
      two_column = wanted["two-column"] == true
      local cm = tonumber(text_of(wanted["column-cm"]))
      if cm and cm > 0 then column_in = cm / 2.54 end
      before_bibliography = text_of(wanted["before-bibliography"])
      read_bibliographies(meta)
      -- `number-sections` reaches pandoc as an option of the writer, not as metadata
      numbered = PANDOC_WRITER_OPTIONS.number_sections ~= false
      numbered_si = numbered and text_of(wanted["document-role"]) == "si"
    end
  },
  { Header = prepare_heading },
  {
    Blocks = place_references,
    Cite = function(cite)
      if not numbered then return section_by_name(cite) end
    end,
    -- `::: {#fig-x}` around a cell and its image, as the paper template writes figures
    Div = function(div)
      if two_column and div.identifier:match("^fig%-") and not div.attributes["fig-env"]
          and too_wide(div) then
        span(div.attributes)
        return div
      end
    end,
    -- `![caption](file){#fig-x}` on a line of its own
    Figure = function(figure)
      if not (two_column and figure.identifier:match("^fig%-")) or figure.attributes["fig-env"] then
        return nil
      end
      local named = false
      figure:walk({ Image = function(image) named = named or image.attributes["fig-env"] ~= nil end })
      if named or not too_wide(figure) then return nil end
      span(figure.attributes)
      return figure
    end
  },
  {
    Pandoc = function(doc)
      if not placed and #bibliographies > 0 then
        doc.blocks:insert(bibliography_command())
        return doc
      end
    end
  }
}
