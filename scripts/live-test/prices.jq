. as $root
| [.products[] | select((.attributes|tostring|ascii_downcase) | test($pat)) ] as $ps
| $ps[] | . as $p
| ($root.terms.OnDemand[$p.sku] // {} | to_entries[0].value.priceDimensions // {} | to_entries[0].value) as $d
| [($p.attributes.model // $p.attributes.servicename // ""), ($p.attributes.usagetype // ""), ($p.attributes.inferenceType // $p.attributes.feature // ""), ($d.description // ""), ($d.pricePerUnit.USD // ""), ($d.unit // "")] | @tsv
