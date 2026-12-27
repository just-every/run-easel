/** Monthly review columns share a grid, and stack into labelled figures on phones. */
export const reviewStyle = `
.variance-head,.variance-summary{display:grid;grid-template-columns:minmax(140px,2fr) repeat(5,minmax(86px,1fr)) minmax(130px,1.5fr);gap:12px;align-items:center}
.variance-head{padding:12px 16px;color:var(--muted);font-size:13px;border-bottom:1px solid var(--rule)}
.variance-head>span:not(:first-child):not(:last-child),.variance-number{text-align:right}
.variance-summary{list-style:none}
.variance-summary::-webkit-details-marker{display:none}
.variance-line::before{content:'▸';display:inline-block;margin-right:8px}
[open]>.variance-summary .variance-line::before{content:'▾'}
.variance-number{font-variant-numeric:tabular-nums;white-space:nowrap}
.variance-number small{display:none}
.variance-unfavourable{color:var(--red-ink)}
.table-scroll .variance-sources :is(th,td):first-child{width:4em;min-width:4em;max-width:none;text-align:right}
@media(max-width:760px){
 .table-scroll .variance-sources :is(th,td){padding-inline:6px}
}
@media(max-width:1100px){
 .variance-head{display:none}
 .variance-summary{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 8px}
 .variance-line,.variance-line+.variance-number{grid-column:1/-1}.variance-number small{display:block;font-size:13px;color:var(--muted);font-weight:400}
 .variance-number{font-size:13px}.variance-status{grid-column:1/-1}
}
`
