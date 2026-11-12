-- The paper's authors, said the way an RSC article says them (at: post-render).
--
-- An RSC article has no author block of LaTeX's kind: the names stand in one line
-- under the title, each with a star if it is the corresponding author, a letter for
-- each address and a double dagger for authors who contributed equally, and the
-- addresses are notes at the foot of the first column. Both are written here from
-- _authors.yml, for before-body.tex to place:
--
--   scriptorium-rsc.authors     the line of names
--   scriptorium-rsc.footnotes   one per address, with the e-mail of the corresponding
--                               authors there; then the note that there is
--                               Supplementary Information (the dagger on the title),
--                               and the one about equal contributions
--
-- With one address for everybody the letters are left out. The file names formats.py
-- gives (the reference style, the artwork) are passed on as LaTeX, not as text.

local function text_of(value)
  return value and pandoc.utils.stringify(value) or ""
end

local function raw(text)
  return pandoc.RawInline("latex", text)
end

local function is_true(value)
  return value == true or text_of(value) == "true"
end

local function inlines_of(value)
  if value == nil then return pandoc.Inlines({}) end
  if pandoc.utils.type(value) == "Inlines" then return value:clone() end
  return pandoc.Inlines({ pandoc.Str(text_of(value)) })
end

local function letter(number)
  local n = tonumber(text_of(number)) or 1
  return string.char(96 + ((n - 1) % 26) + 1)
end

-- "Department, Institution, Town, Country", from whichever parts the address has.
local function address(affiliation)
  local out = pandoc.Inlines({})
  for _, key in ipairs({ "department", "name", "address", "city", "region", "postal-code", "country" }) do
    if affiliation[key] and text_of(affiliation[key]) ~= "" then
      if #out > 0 then out:extend({ pandoc.Str(","), pandoc.Space() }) end
      out:extend(inlines_of(affiliation[key]))
    end
  end
  if #out > 0 and not text_of(out):match("%.$") then out:insert(pandoc.Str(".")) end
  return out
end

local function names_line(authors, lettered)
  local line = pandoc.Inlines({})
  for i, author in ipairs(authors) do
    line:extend(inlines_of(author.name and author.name.literal))
    if #authors > 2 and i < #authors then line:insert(pandoc.Str(",")) end
    local attributes = author.attributes or {}
    local marks = is_true(attributes.corresponding) and "$^{\\ast}$" or ""
    local letters = {}
    if lettered then
      for _, affiliation in ipairs(author.affiliations or {}) do
        table.insert(letters, letter(affiliation.number))
      end
    end
    local inner = table.concat(letters, ",") .. (is_true(attributes["equal-contributor"]) and "\\ddag" or "")
    if inner ~= "" then marks = marks .. "\\textit{$^{" .. inner .. "}$}" end
    if marks ~= "" then line:insert(raw(marks)) end
    if i == #authors - 1 then
      line:extend({ pandoc.Space(), pandoc.Str("and"), pandoc.Space() })
    elseif i < #authors then
      line:insert(pandoc.Space())
    end
  end
  return line
end

-- The corresponding authors' addresses, by the number of the affiliation each is at
-- (0: none given).
local function emails_by_affiliation(authors)
  local found = {}
  for _, author in ipairs(authors) do
    if is_true((author.attributes or {}).corresponding) and author.email then
      local first = (author.affiliations or {})[1]
      local at = first and (tonumber(text_of(first.number)) or 0) or 0
      found[at] = found[at] or {}
      table.insert(found[at], text_of(author.email))
    end
  end
  return found
end

return {
  {
    Meta = function(meta)
      local rsc = meta["scriptorium-rsc"] or {}
      local authors = meta["by-author"] or {}
      local affiliations = meta["by-affiliation"] or {}
      local lettered = #affiliations > 1
      rsc.authors = pandoc.MetaInlines(names_line(authors, lettered))

      local emails = emails_by_affiliation(authors)
      local notes = pandoc.List()
      for i, affiliation in ipairs(affiliations) do
        local number = tonumber(text_of(affiliation.number)) or i
        local note = pandoc.Inlines({ raw("\\textit{" .. (lettered and "$^{" .. letter(number) .. "}$~" or "")) })
        note:extend(address(affiliation))
        local here = emails[number] or {}
        if i == 1 then
          for _, email in ipairs(emails[0] or {}) do table.insert(here, email) end
        end
        if #here > 0 then
          note:extend({ pandoc.Space(), pandoc.Str("E-mail:"), pandoc.Space(), pandoc.Str(table.concat(here, "; ")) })
        end
        note:insert(raw("}"))
        notes:insert(pandoc.MetaInlines(note))
      end
      if #affiliations == 0 and emails[0] then   -- nobody has an address, but somebody is to be written to
        notes:insert(pandoc.MetaInlines(pandoc.Inlines({
          raw("\\textit{"), pandoc.Str("E-mail:"), pandoc.Space(), pandoc.Str(table.concat(emails[0], "; ")), raw("}") })))
      end
      if is_true(rsc.esi) then
        local note = pandoc.Inlines({ raw("\\dag~") })
        note:extend(meta["si-note"] and inlines_of(meta["si-note"])
          or pandoc.Inlines({ pandoc.Str("Supplementary"), pandoc.Space(), pandoc.Str("Information"),
                              pandoc.Space(), pandoc.Str("available.") }))
        notes:insert(pandoc.MetaInlines(note))
      end
      for _, author in ipairs(authors) do
        if is_true((author.attributes or {})["equal-contributor"]) then
          local note = pandoc.Inlines({ raw("\\ddag~") })
          note:extend(meta["equal-note"] and inlines_of(meta["equal-note"])
            or pandoc.Inlines({ pandoc.Str("These"), pandoc.Space(), pandoc.Str("authors"), pandoc.Space(),
                                pandoc.Str("contributed"), pandoc.Space(), pandoc.Str("equally"), pandoc.Space(),
                                pandoc.Str("to"), pandoc.Space(), pandoc.Str("this"), pandoc.Space(),
                                pandoc.Str("work.") }))
          notes:insert(pandoc.MetaInlines(note))
          break
        end
      end
      rsc.footnotes = pandoc.MetaList(notes)
      -- file names as LaTeX takes them: as text, an underscore would be escaped
      if rsc.style then rsc.style = pandoc.MetaInlines({ raw(text_of(rsc.style)) }) end
      for key, value in pairs(rsc.artwork or {}) do
        rsc.artwork[key] = pandoc.MetaInlines({ raw(text_of(value)) })
      end
      meta["scriptorium-rsc"] = rsc
      return meta
    end
  }
}
