import { sharedFormula } from './xlsx-formulas'
// A small reader for Excel workbooks (.xlsx). It reads each cell's cached
// value and keeps its formula text as provenance. It never evaluates a formula
// and runs no macro: what Excel last calculated is what Easel sees.
import { requireThat } from './types'
import { zipEntries } from './zip'

export type XlsxCell = { ref: string; row: number; col: number; value: string | number | boolean | null; formula?: string; error?: string }
export type XlsxSheet = { name: string; cells: XlsxCell[] }

const MAX_ENTRY = 40_000_000

const decodeXml = (s: string) => s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_, e: string) =>
 e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'amp' ? '&' : e === 'quot' ? '"' : e === 'apos' ? "'" : String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))))
const attr = (tag: string, name: string) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? decodeXml(m[1]) : undefined }
const texts = (xml: string) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)].map(m => decodeXml(m[1] ?? '')).join('')

export function columnIndex(ref: string) {
 const letters = /^[A-Z]+/.exec(ref)![0]
 return [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0)
}
export const columnName = (index: number): string => (index > 26 ? columnName(Math.floor((index - 1) / 26)) : '') + String.fromCharCode(65 + ((index - 1) % 26))

export async function readXlsx(bytes: Uint8Array): Promise<XlsxSheet[]> {
 requireThat(bytes.length > 0 && bytes.length <= 5_000_000, 'Choose an .xlsx workbook of at most 5 MB')
 const files = zipEntries(bytes, '.xlsx workbook')
 const read = async (name: string) => { const f = files.get(name); return f ? new TextDecoder().decode(await f(MAX_ENTRY)) : null }
 const workbook = await read('xl/workbook.xml')
 requireThat(workbook, 'This zip file is not an Excel workbook (xl/workbook.xml is missing)')
 const rels = (await read('xl/_rels/workbook.xml.rels')) ?? ''
 const targets = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map(m => [attr(m[0], 'Id'), attr(m[0], 'Target')]))
 const shared = [...((await read('xl/sharedStrings.xml')) ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => texts(m[1]))
 const sheets: XlsxSheet[] = []
 for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
  const name = attr(m[0], 'name') ?? 'Sheet'
  const target = targets.get(attr(m[0], 'r:id'))
  if (!target) continue
  const path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`
  const xml = await read(path)
  if (!xml) continue
  const cells: XlsxCell[] = []
  const sharedFormulas=new Map<string,{ref:string;formula:string}>(),sharedCells:{cell:XlsxCell;id:string}[]=[]
  for (const c of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
   const tag = `<c${c[1]}>`, body = c[2] ?? ''
   const ref = attr(tag, 'r')
   if (!ref) continue
   const type = attr(tag, 't') ?? 'n'
   const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1]
   const formulaTag=/<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(body)
   const f=formulaTag?.[2]
   const cell: XlsxCell = { ref, row: Number(/\d+$/.exec(ref)![0]), col: columnIndex(ref), value: null, ...(f !== undefined ? { formula: '=' + decodeXml(f) } : {}) }
   if (type === 's' && v !== undefined) cell.value = shared[Number(v)] ?? ''
   else if (type === 'inlineStr') cell.value = texts(body)
   else if (type === 'str') cell.value = v === undefined ? '' : decodeXml(v)
   else if (type === 'b') cell.value = v === '1'
   else if (type === 'e') cell.error = v === undefined ? '#ERROR' : decodeXml(v)
   else if (v !== undefined && v !== '') cell.value = Number(v)
   if(formulaTag && attr(`<f${formulaTag[1]}>`,'t')==='shared') {
    const id=attr(`<f${formulaTag[1]}>`,'si') ?? ''
    if(f!==undefined)sharedFormulas.set(id,{ref,formula:'='+decodeXml(f)})
    else sharedCells.push({cell,id})
   }
   cells.push(cell)
  }
  for(const {cell,id} of sharedCells) {
   const anchor=sharedFormulas.get(id)
   requireThat(anchor,'A shared workbook formula has no source cell')
   cell.formula=sharedFormula(anchor.formula,anchor.ref,cell.ref)
  }
  sheets.push({ name, cells })
 }
 requireThat(sheets.length > 0, 'The workbook has no readable worksheets')
 return sheets
}
