migrate(
  (app) => {
    // 1. Novo campo INTEIRO de garantia linear dos módulos, em % sobre 25 anos.
    //    Substitui o campo texto `warranty_linear` (string livre, ex: "84%").
    //    Null = não informado.
    const modulesCol = app.findCollectionByNameOrId('pv_modules')
    if (!modulesCol.fields.getByName('warranty_linear_25y')) {
      modulesCol.fields.add(new NumberField({ name: 'warranty_linear_25y', onlyInt: true }))
    }
    app.save(modulesCol)

    // 2. Backfill: extrai o número dos valores de string existentes
    //    (ex: "84%" → 84, "84,8% em 25 anos" → 85 arredondado).
    //    O que não parsear (texto solto) fica vazio.
    try {
      const rows = app
        .db()
        .newQuery(
          `SELECT id, warranty_linear FROM pv_modules
           WHERE warranty_linear IS NOT NULL AND warranty_linear != ''
             AND (warranty_linear_25y IS NULL OR warranty_linear_25y = 0)`,
        )
        .all()
      for (const row of rows) {
        const raw = String(row.warranty_linear || '')
        const m = raw.replace(',', '.').match(/\d+(\.\d+)?/)
        if (!m) continue
        const n = Math.round(parseFloat(m[0]))
        if (n <= 0 || n > 100) continue
        const rec = app.findRecordById('pv_modules', row.id)
        rec.set('warranty_linear_25y', n)
        app.save(rec)
      }
    } catch (e) {
      console.log('Aviso no backfill de warranty_linear_25y:', e)
    }

    // 3. Remove o campo texto antigo warranty_linear.
    if (modulesCol.fields.getByName('warranty_linear')) {
      modulesCol.fields.removeByName('warranty_linear')
    }
    app.save(modulesCol)
  },
  (app) => {
    // Down: recria warranty_linear como texto vazio; o inteiro permanece.
    const modulesCol = app.findCollectionByNameOrId('pv_modules')
    if (!modulesCol.fields.getByName('warranty_linear')) {
      modulesCol.fields.add(new TextField({ name: 'warranty_linear' }))
    }
    app.save(modulesCol)
  },
)
