// app/api/reconcile/transfer-analysis/route.ts
// La AI analiza una posible transferencia entre cuentas propias:
// de donde viene el dinero, cual fue el deposito ORIGINAL y a donde va.
// POST { from_tx, to_tx } -> { analysis }
import { NextRequest, NextResponse } from 'next/server'
import { GoogleGenerativeAI } from '@google/generative-ai'
import { supabaseServer } from '@/lib/supabase-server'

const money = (n: any) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export async function POST(req: NextRequest) {
  try {
    const { from_tx, to_tx } = await req.json()
    if (!from_tx || !to_tx) return NextResponse.json({ error: 'Faltan ids' }, { status: 400 })
    const sb = supabaseServer()
    const { data: txs } = await sb.from('bank_transactions').select('id,date,bank_account,detail,debit,credit').in('id', [from_tx, to_tx])
    const from = (txs || []).find((t: any) => String(t.id) === String(from_tx))
    const to = (txs || []).find((t: any) => String(t.id) === String(to_tx))
    if (!from || !to) return NextResponse.json({ error: 'Movimientos no encontrados' }, { status: 404 })

    // Historial reciente de ambas cuentas para rastrear el deposito original.
    const { data: hist } = await sb.from('bank_transactions')
      .select('date,bank_account,detail,debit,credit')
      .eq('entry_type', 'real')
      .in('bank_account', [from.bank_account, to.bank_account])
      .order('date', { ascending: false }).limit(40)

    const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || '')
    const model = genAI.getGenerativeModel({ model: 'gemini-3.8-flash' } as any)
    const prompt = `Eres el analista financiero de Island City Transit (servicio de carro privado, Long Island NY). Analiza esta POSIBLE transferencia entre cuentas propias del dueño. Responde SIEMPRE en español.

REGLAS DE FORMATO (obligatorias):
- Primera línea: veredicto en UNA frase corta ("Es una transferencia de A a B" o "No parece transferencia porque...").
- Después: máximo 4 viñetas cortas: cuenta origen, cuenta destino, naturaleza (Zelle / bank transfer / etc.), y cuál fue el DEPÓSITO ORIGINAL si puedes rastrearlo en el historial (de dónde vino el dinero primero).
- Números con $ y 2 decimales. PROHIBIDO más de 5 líneas en total.

SALIDA (débito) ${money(from.debit)} el ${from.date} — cuenta: ${from.bank_account} — detalle: "${from.detail}"
ENTRADA (crédito) ${money(to.credit)} el ${to.date} — cuenta: ${to.bank_account} — detalle: "${to.detail}"

HISTORIAL RECIENTE DE AMBAS CUENTAS (para rastrear el origen):
${(hist || []).map((h: any) => `${h.date} | ${h.bank_account} | ${h.detail} | -${money(h.debit)} +${money(h.credit)}`).join('\n')}`

Si el dinero entró primero a una cuenta como depósito externo y luego se movió, dilo claramente: ese es el depósito original y NO debe contarse como ingreso dos veces.`

    const res = await model.generateContent(prompt)
    const analysis = res.response.text().trim()
    return NextResponse.json({ analysis })
  } catch (err: any) {
    const low = String(err.message || '').toLowerCase()
    if (low.includes('api key') || low.includes('403') || low.includes('unregistered')) {
      return NextResponse.json({ error: 'Falta la llave de Gemini en Vercel.' }, { status: 500 })
    }
    return NextResponse.json({ error: 'No pude analizar. Intenta de nuevo.' }, { status: 500 })
  }
}
