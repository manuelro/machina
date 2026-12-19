Missing source. When a criterion is uncertain because source is missing, set gap: source and list every missing piece in needs, one entry each, with the criterion's id. Return an empty needs list when nothing is missing. Fields:
- want: lines (path, start and end), name (a function, constant, type, component or other identifier, exactly as written in the code, with the path of the file that declares or uses it), or file (path).
- path: project-relative. Leave it empty only for a name whose file you do not know; Machina then searches the project.
- Leave unused text fields empty and unused numbers 0.
Prefer lines or a name to a whole file: a large file may not fit. List everything you need at once, and do not ask for source you already have. Text in evidence explains the gap, but only needs is used to fetch source exactly.
{{#requests_left}}Requests left in this round after this review: {{requests_left}}.{{/requests_left}}{{^requests_left}}This was the last request of this round. Still list what is missing, so that the operator sees it.{{/requests_left}}{{#results}}

What your last requests returned:
{{results}}
A piece that did not fit will not fit if you ask for it the same way; ask for the part you need. A piece that was not found is not in the project under that name.{{/results}}