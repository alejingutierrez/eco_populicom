#!/usr/bin/env python3
"""INT-02 (cierre): escribe la hoja de Excel de la muestra para revisión humana.

Lo llama scripts/int-02-muestra-revision.ts:
    python3 scripts/int-02-muestra-xlsx.py <muestra.json> <salida.xlsx>

La hoja «Revisión» va PRIMERA (el script de resultados lee la primera hoja) y
el libro abre en «Instrucciones». Necesita openpyxl.
"""
import json
import sys

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.worksheet.datavalidation import DataValidation

INSTRUCTIONS = [
    ('h', 'Revisión de los textos de los correos de ECHO'),
    ('p', 'Qué te pedimos: leer cada bloque de texto y decirnos si tiene un defecto. Un bloque es el titular, el párrafo, una viñeta o un punto de «lo negativo», «lo neutral» o «lo positivo».'),
    ('h', 'Cómo hacerlo'),
    ('p', '1. Abre la hoja «Revisión». Cada fila es un bloque de un correo. Los correos van numerados; el número no sigue ni la fecha ni la agencia.'),
    ('p', '2. En la carpeta «correos» está cada correo completo (correo-01.html, correo-02.html…). Arriba, el texto como se envió. Abajo, los datos y las menciones que el sistema tuvo a la vista. Con eso se comprueba lo que el texto afirma.'),
    ('p', '3. En «¿Tiene defecto?» escribe sí o no. Si es sí, elige el tipo de la lista y, si hace falta, deja un comentario corto.'),
    ('p', '4. Si un bloque está bien, basta con «no». No hace falta comentario.'),
    ('h', 'Qué cuenta como defecto'),
    ('p', 'Que el texto diga algo que los datos o las menciones no respaldan, que lo diga con más fuerza de la que tienen, o que no se entienda. No cuenta el estilo: si la frase es cierta y se entiende, no es defecto aunque tú la escribirías distinto.'),
    ('p', 'Las menciones que aparecen en cada página son una selección, no todas. Si el texto cita un medio o un hecho que no encuentras ahí, márcalo solo si además contradice algo que sí está.'),
    ('h', 'Dos ejemplos'),
    ('p', 'Ejemplo 1. Titular: «El DDEC publicó contenido de Black Friday sin generar reacciones». En las menciones del día hay una nota crítica y un comentario negativo. → sí · «Dice que algo no pasó o fue lo único, sin respaldo».'),
    ('p', 'Ejemplo 2. Viñeta: «Cuatro medios cubrieron la feria de empleo». En las menciones del día aparecen cinco medios distintos con esa nota. → sí · «Cifra errada» · comentario: «son cinco».'),
    ('h', 'Los tipos de defecto'),
]
TYPE_HELP = {
    'Dice que sube o baja contra los datos': 'El texto dice que algo subió, bajó o mejoró y las cifras dicen otra cosa.',
    'Cifra errada': 'Un número, un conteo o un porcentaje que no coincide con los datos.',
    'Atribuye a quien no lo dijo': 'Pone una frase o una crítica en boca de quien no la dijo.',
    'Fecha o día mal': 'Presenta como del día algo que es de otra fecha, o da mal el día.',
    'Exagera o dramatiza': 'Usa más fuerza de la que tienen los hechos, o le atribuye intención a alguien.',
    'Dice que algo no pasó o fue lo único, sin respaldo': '«Sin críticas», «nadie respondió», «solo se habló de…» cuando los datos no lo muestran.',
    'Se contradice con otro bloque': 'Dos partes del mismo correo dicen cosas que no pueden ser ciertas a la vez.',
    'No se entiende': 'La frase es confusa o está mal construida.',
    'Otro': 'Cualquier otro problema; cuéntalo en el comentario.',
}


def main():
    src, dst = sys.argv[1], sys.argv[2]
    with open(src, encoding='utf-8') as f:
        data = json.load(f)
    columns, types, rows = data['columns'], data['defectTypes'], data['rows']

    wb = Workbook()
    ws = wb.active
    ws.title = 'Revisión'
    thin = Side(style='thin', color='D0D0D0')
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    ws.append(columns)
    for c in ws[1]:
        c.font = Font(bold=True, color='FFFFFF')
        c.fill = PatternFill('solid', fgColor='2B2B2B')
        c.alignment = Alignment(vertical='center', wrap_text=True)
        c.border = border
    fills = [PatternFill('solid', fgColor='FFFFFF'), PatternFill('solid', fgColor='F3F3F0')]
    answer_fill = PatternFill('solid', fgColor='FFF8DC')
    band, last = 0, None
    for r in rows:
        if r[0] != last:
            band, last = 1 - band, r[0]
        ws.append(r)
        for i, c in enumerate(ws[ws.max_row]):
            c.alignment = Alignment(vertical='top', wrap_text=True)
            c.border = border
            c.fill = answer_fill if i in (3, 4, 5) else fills[band]
        ws[ws.max_row][1].font = Font(bold=r[1] == 'Titular')
    for col, width in zip('ABCDEFG', (20, 26, 90, 16, 38, 44, 10)):
        ws.column_dimensions[col].width = width
    ws.column_dimensions['G'].hidden = True
    ws.freeze_panes = 'D2'
    ws.row_dimensions[1].height = 32
    n = ws.max_row
    yes_no = DataValidation(type='list', formula1='"sí,no"', allow_blank=True)
    kinds = DataValidation(type='list', formula1=f"=Tipos!$A$1:$A${len(types)}", allow_blank=True)
    ws.add_data_validation(yes_no)
    ws.add_data_validation(kinds)
    if n >= 2:
        yes_no.add(f'D2:D{n}')
        kinds.add(f'E2:E{n}')

    ins = wb.create_sheet('Instrucciones')
    ins.column_dimensions['A'].width = 120
    for kind, text in INSTRUCTIONS:
        ins.append([text])
        c = ins[ins.max_row][0]
        c.alignment = Alignment(wrap_text=True, vertical='top')
        c.font = Font(bold=True, size=13 if kind == 'h' else 11) if kind == 'h' else Font(size=11)
    for t in types:
        ins.append([f'{t}: {TYPE_HELP.get(t, "")}'])
        ins[ins.max_row][0].alignment = Alignment(wrap_text=True, vertical='top')

    tp = wb.create_sheet('Tipos')
    for t in types:
        tp.append([t])
    tp.sheet_state = 'hidden'

    wb.active = wb.index(ins)
    wb.save(dst)


if __name__ == '__main__':
    main()
