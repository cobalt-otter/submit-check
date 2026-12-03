# SubmitCheck rule schemas

Use [rules-v1.schema.json](rules-v1.schema.json) for legacy rules and [rules-v2.schema.json](rules-v2.schema.json) for pattern rules. Both use JSON Schema Draft 2020-12. Both schemas use ECMAScript Unicode property escapes to check path characters.

SubmitCheck also checks that allowed suffixes are unique after lowercasing and that literal required filenames use allowed suffixes. V2 rejects identical patterns in the required and forbidden lists. The runtime also checks that path components are portable across supported systems, including Windows reserved device names. Validate rules in the application to check these constraints.

## V2 pattern syntax

Patterns match files by case-sensitive paths. Use paths relative to the ZIP root or selected folder. With the single-folder policy, use paths relative to the sole child folder. The root policy accepts filename patterns without slashes.

| Form | Match |
| --- | --- |
| `report.pdf` | This single filename in the rule's root |
| `notes/*.txt` | TXT filenames directly in `notes`, with zero or more characters before the suffix |
| `projects/?.pdf` | A PDF filename with one Unicode code point before the suffix in `projects` |
| `**/report.pdf` | `report.pdf` at the rule's root or in any subfolder |
| `supporting/**/notes-*.txt` | Files with matching names in `supporting` and its subfolders |

`*` and `?` stay within one path component. `**` occupies a whole component and can match zero or more components. Other permitted punctuation represents literal text. Required patterns need at least one matching file. Missing optional matches still pass. Each forbidden pattern fails if any file matches.

Each pattern list accepts up to 64 unique entries of at most 256 Unicode code points and 64 path components. Allowed extensions compare the final filename suffix case-insensitively. Byte limits must be positive safe integers. `maxFiles` is 1–1,000 and excludes directory entries. `maxDepth` is 1–64 and includes a filename as a component. The sole wrapper in single-folder mode is excluded from the rule depth. If wildcard matching reaches the two-million-step limit, simplify the patterns or add specific path prefixes.
