migrate(
  (app) => {
    // 0141 só adicionou o campo; registros antigos ficaram sem valor (falso no PocketBase).
    // Backfill idempotente: o que ainda esta sem valor conta como disponivel.
    try {
      const modules = app.findRecordsByFilter('pv_modules', 'available = false', '', 5000, 0)
      for (const rec of modules) {
        if (rec.get('available') === false) {
          rec.set('available', true)
          app.save(rec)
        }
      }
      const inverters = app.findRecordsByFilter('pv_inverters', 'available = false', '', 5000, 0)
      for (const rec of inverters) {
        if (rec.get('available') === false) {
          rec.set('available', true)
          app.save(rec)
        }
      }
    } catch (e) {
      console.log('Aviso ao preencher status inicial dos catalogos: ' + e)
    }
  },
  (app) => {
    // Down nao desfaz o backfill (era o estado sem campo); mantem os valores atuais.
  },
)
