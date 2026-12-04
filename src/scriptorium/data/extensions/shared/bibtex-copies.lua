-- Replace the paper's databases after Quarto merges the bibliography lists.
-- With natbib, Quarto also rewrites a #refs div using its pre-filter filenames.
function Pandoc(doc)
  local copies = doc.meta["scriptorium-bibtex-copies"]
  local bibs = doc.meta.bibliography
  local method = PANDOC_WRITER_OPTIONS.cite_method
  if not copies or not bibs or (method ~= "natbib" and method ~= "biblatex") then return doc end
  if pandoc.utils.type(bibs) ~= "List" then bibs = {bibs} end
  local files = pandoc.List()
  for _, bib in ipairs(bibs) do
    local path = pandoc.path.normalize(pandoc.utils.stringify(bib))
    files:insert(pandoc.utils.stringify(copies[path] or bib))
  end
  doc.meta.bibliography = files
  if method == "natbib" then
    local placed = false
    doc = doc:walk({Div = function(div)
      if div.identifier == "refs" then
        if placed then return {} end
        placed = true
        return pandoc.RawBlock("latex", "\\renewcommand{\\bibsection}{}\n\\bibliography{" ..
                               table.concat(files, ",") .. "}")
      end
    end})
    if placed then doc.meta.bibliography = nil end
  end
  doc.meta["scriptorium-bibtex-copies"] = nil
  return doc
end
