migrate(
  (app) => {
    // Campos do template 5: garantia de instalação/mão de obra (anos) e
    // etapas de execução (pós-venda), configurados por companhia na aba Geral.
    const col = app.findCollectionByNameOrId('proposal_settings')

    if (!col.fields.getByName('installation_warranty_years')) {
      const warranty = new NumberField({ name: 'installation_warranty_years' })
      warranty.min = 0
      warranty.onlyInt = true
      col.fields.add(warranty)
    }

    if (!col.fields.getByName('execution_stages')) {
      col.fields.add(new JSONField({ name: 'execution_stages', maxSize: 2000000 }))
    }

    app.save(col)

    // Backfill idempotente: default 2 anos e lista vazia para registros antigos.
    try {
      app
        .db()
        .newQuery(
          'UPDATE proposal_settings SET installation_warranty_years = 2 WHERE installation_warranty_years IS NULL',
        )
        .execute()
      app
        .db()
        .newQuery(
          "UPDATE proposal_settings SET execution_stages = '[]' WHERE execution_stages IS NULL",
        )
        .execute()
    } catch (e) {
      console.log('Aviso ao preencher valores iniciais de garantia/etapas:', e)
    }
  },
  (app) => {
    const col = app.findCollectionByNameOrId('proposal_settings')
    if (col.fields.getByName('installation_warranty_years')) {
      col.fields.removeByName('installation_warranty_years')
    }
    if (col.fields.getByName('execution_stages')) {
      col.fields.removeByName('execution_stages')
    }
    app.save(col)
  },
)
