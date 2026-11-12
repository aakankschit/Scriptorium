-- The parts of a Scriptorium paper that a journal's LaTeX wants said its own way, once
-- Quarto has finished with the document (at: post-render). Shared by Scriptorium's
-- journal formats, which say what they want under `scriptorium:` in the metadata.
--
--   * with `plain-cite`, a plain citation is written with that command (\cite), the
--     one that is moved to after the punctuation that follows it, as chemistry
--     journals set superscript numbers;
--   * in two columns a table becomes a float with a `tabular` in it, because
--     pandoc's `longtable` cannot be set in two columns;
--   * text that carries a sentence on after a displayed equation ("where x is ...")
--     is not indented as a new paragraph, though Markdown makes it one;
--   * each author's address is kept as typed, for a command that sets it with \url
--     (escaped, an underscore prints as a backslash and an underscore), and the
--     corresponding authors' addresses are gathered in one line (`emails`);
--   * with `si`, the title loses its "Supporting Information:", for a class that
--     prints the words itself;
--   * the graphic for the table of contents is named with its extension.

local two_column, si, cite_command = false, false, ""
local tables_written = false
local multirow = false

local function text_of(value)
  return value and pandoc.utils.stringify(value) or ""
end

local function raw(text)
  return pandoc.RawInline("latex", text)
end

local function exists(path)
  local file = io.open(path, "rb")
  if file then file:close() end
  return file ~= nil
end

-- natbib's \citep stays where it is written; \cite, with achemso or natmove, moves past
-- a full stop or comma. Citations with a page or a prefix, and those in the text ("Smith
-- showed"), are left as pandoc writes them.
local function plain_citation(cite)
  if cite_command == "" then return nil end
  local keys = {}
  for _, citation in ipairs(cite.citations) do
    if citation.mode ~= "NormalCitation" or #citation.prefix > 0 or #citation.suffix > 0 then
      return nil
    end
    table.insert(keys, citation.id)
  end
  return pandoc.RawInline("latex", "\\" .. cite_command .. "{" .. table.concat(keys, ",") .. "}")
end

-- ---------------------------------------------------------------------------
-- The sentence around a displayed equation
-- ---------------------------------------------------------------------------

local function only_an_equation(block)
  if block.t ~= "Para" then return false end
  local equation, words = false, false
  block:walk({
    Math = function(math)
      if math.mathtype == "DisplayMath" then equation = true else words = true end
    end,
    RawInline = function(el)
      if el.text:match("\\begin{equation") or el.text:match("\\begin{align") then equation = true end
    end,
    Str = function() words = true end
  })
  return equation and not words
end

-- Markdown needs a blank line after `$$ ... $$ {#eq-x}`, which starts a paragraph. One
-- that begins in lower case is the same sentence going on, so it is set without the indent.
local function carry_on_after_equations(blocks)
  local changed = false
  for i = 2, #blocks do
    local block, first = blocks[i], blocks[i].t == "Para" and blocks[i].content[1]
    if first and first.t == "Str" and first.text:match("^%l") and only_an_equation(blocks[i - 1]) then
      block.content:insert(1, pandoc.RawInline("latex", "\\noindent "))
      changed = true
    end
  end
  if changed then return blocks end
end

-- ---------------------------------------------------------------------------
-- Tables in two columns
-- ---------------------------------------------------------------------------

-- The text from `open` (the index of a `{`) to the brace that closes it.
local function braced(text, open)
  local depth = 0
  for i = open, #text do
    local c, escaped = text:sub(i, i), text:sub(i - 1, i - 1) == "\\"
    if c == "{" and not escaped then
      depth = depth + 1
    elseif c == "}" and not escaped then
      depth = depth - 1
      if depth == 0 then return text:sub(open + 1, i - 1), i end
    end
  end
end

-- pandoc's longtable, taken apart: its column list, caption, head, rows and closing rule.
local function longtable_parts(tex)
  local s, e = tex:find("\\begin{longtable}%[[^%]]*%]", 1)
  if not s then return nil end
  local columns, close = braced(tex, e + 1)
  local finish = tex:find("\\end{longtable}", close or 1, true)
  if not columns or not finish then return nil end
  local body = tex:sub(close + 1, finish - 1)
  local caption, head = "", ""
  local first = body:find("\\endfirsthead", 1, true)
  local head_end, head_stop = body:find("\\endhead", 1, true)
  local foot_end, foot_stop = body:find("\\endlastfoot", 1, true)
  if not head_end or not foot_end or foot_end < head_end then return nil end
  if first then
    -- with a caption, the first head carries it and the head is written a second time for later pages
    local opening = body:sub(1, first - 1)
    local cut_s, cut_e = opening:find("\\tabularnewline", 1, true)
    if not cut_s then return nil end
    caption, head = opening:sub(1, cut_s - 1), opening:sub(cut_e + 1)
  else
    head = body:sub(1, head_end - 1)
  end
  return {
    columns = columns,
    caption = caption,
    head = head,
    foot = body:sub(head_stop + 1, foot_end - 1),
    rows = body:sub(foot_stop + 1),
  }
end

-- A rough width in characters, to tell a table that fits a column from one that needs both.
local function width_in_characters(tbl)
  local widths = {}
  local function measure(rows)
    for _, row in ipairs(rows) do
      for i, cell in ipairs(row.cells) do
        local n = utf8.len(pandoc.utils.stringify(cell.contents)) or 0
        if cell.col_span == 1 and n > (widths[i] or 0) then widths[i] = n end
      end
    end
  end
  measure(tbl.head.rows)
  for _, body in ipairs(tbl.bodies) do
    measure(body.head)
    measure(body.body)
  end
  local total = 0
  for _, n in pairs(widths) do total = total + n + 2 end
  return total
end

local function strip(text)
  return (text:gsub("^%s+", ""):gsub("%s+$", ""))
end

local function two_column_table(tbl)
  local ok, tex = pcall(pandoc.write, pandoc.Pandoc({ tbl }), "latex", PANDOC_WRITER_OPTIONS)
  local parts = ok and longtable_parts(tex) or nil
  if not parts then
    quarto.log.warning("scriptorium: a table could not be rewritten for two columns and is left as pandoc wrote it")
    return nil
  end
  -- about forty characters of twelve-point type fit one column
  local wide = width_in_characters(tbl) > 40 or #tbl.colspecs > 4
  local env = wide and "table*" or "table"
  local lines = { "\\begin{" .. env .. "}" .. (wide and "[tp]" or "") }
  if strip(parts.caption) ~= "" then table.insert(lines, strip(parts.caption)) end
  table.insert(lines, "\\centering")
  table.insert(lines, "\\begin{tabular}{" .. parts.columns .. "}")
  for _, piece in ipairs({ parts.head, parts.rows, parts.foot }) do
    if strip(piece) ~= "" then table.insert(lines, strip(piece)) end
  end
  table.insert(lines, "\\end{tabular}")
  table.insert(lines, "\\end{" .. env .. "}")
  tables_written = true
  multirow = multirow or tex:find("\\multirow", 1, true) ~= nil
  return pandoc.RawBlock("latex", table.concat(lines, "\n"))
end

-- ---------------------------------------------------------------------------
-- The front matter
-- ---------------------------------------------------------------------------

-- An address as a command that sets it with \url can take it inside an argument.
local function email_for_url(value)
  local text = text_of(value):gsub("[%s{}\\]", "")
  text = text:gsub("([%%#])", "\\%1")
  return text
end

local PREFIX = { "supporting", "information" }

-- "Supporting Information: Title" without its first two words and the colon.
local function without_si_prefix(title)
  if pandoc.utils.type(title) ~= "Inlines" then return title end
  local words, at = 0, 0
  for i, inline in ipairs(title) do
    if inline.t == "Str" then
      words = words + 1
      local word = inline.text:lower():gsub("[:%.]$", "")
      if word ~= PREFIX[words] then return title end
      if words == #PREFIX then at = i break end
    elseif inline.t ~= "Space" and inline.t ~= "SoftBreak" then
      return title
    end
  end
  if at == 0 then return title end
  local rest = pandoc.Inlines({})
  for i = at + 1, #title do rest:insert(title[i]) end
  while #rest > 0 and (rest[1].t == "Space" or rest[1].t == "SoftBreak"
      or (rest[1].t == "Str" and rest[1].text:match("^[:%-–—]$"))) do
    rest:remove(1)
  end
  return #rest > 0 and rest or title
end

local function graphic_file(meta)
  local path = text_of(meta["graphical-abstract"])
  if path == "" then return nil end
  if path:match("%.%w+$") then return exists(path) and path or nil end
  for _, ext in ipairs({ ".pdf", ".png", ".jpg", ".jpeg" }) do
    if exists(path .. ext) then return path .. ext end
  end
end

return {
  {
    Meta = function(meta)
      local wanted = meta.scriptorium or {}
      two_column = wanted["two-column"] == true
      si = wanted.si == true
      cite_command = text_of(wanted["plain-cite"])
    end
  },
  {
    Cite = plain_citation,
    Blocks = carry_on_after_equations,
    Table = function(tbl)
      if two_column then return two_column_table(tbl) end
    end
  },
  {
    Meta = function(meta)
      local wanted = meta.scriptorium or {}
      if si then
        if meta.title then meta.title = without_si_prefix(meta.title) end
      else
        local graphic = graphic_file(meta)
        if graphic then
          wanted["toc-graphic"] = pandoc.MetaInlines({ raw(graphic) })
        elseif text_of(meta["graphical-abstract"]) ~= "" then
          quarto.log.warning("scriptorium: no file for graphical-abstract: " .. text_of(meta["graphical-abstract"]))
        end
      end
      local emails = pandoc.Inlines({})
      for _, author in ipairs(meta["by-author"] or {}) do
        local attributes = author.attributes or {}
        if author.email then
          author["raw-email"] = pandoc.MetaInlines({ raw(email_for_url(author.email)) })
          if attributes.corresponding == true or text_of(attributes.corresponding) == "true" then
            if #emails > 0 then emails:extend({ pandoc.Str(";"), pandoc.Space() }) end
            emails:insert(pandoc.Str(text_of(author.email)))
          end
        end
        if attributes["equal-contributor"] == true or text_of(attributes["equal-contributor"]) == "true" then
          wanted.equal = true
        end
      end
      -- for a title block that lists the corresponding authors' addresses in one line
      if #emails > 0 then wanted.emails = pandoc.MetaInlines(emails) end
      meta.scriptorium = wanted
      if tables_written then
        -- the packages pandoc's template loads for its own tables, which the rewritten ones still use
        meta.tables = true
        if multirow then meta.multirow = true end
      end
      return meta
    end
  }
}
