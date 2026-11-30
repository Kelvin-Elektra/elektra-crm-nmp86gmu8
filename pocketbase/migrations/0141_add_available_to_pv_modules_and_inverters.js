migrate(
  (app) => {
    // Campo de disponibilidade (status) nos catálogos de módulos e inversores.
    // Bool opcional: registros antigos sem o campo são tratados como disponíveis pela UI.
    const modulesCol = app.findCollectionByNameOrId('pv_modules')
    if (!modulesCol.fields.getByName('available')) {
      modulesCol.fields.add(new BoolField({ name: 'available' }))
    }
    app.save(modulesCol)

    const invertersCol = app.findCollectionByNameOrId('pv_inverters')
    if (!invertersCol.fields.getByName('available')) {
      invertersCol.fields.add(new BoolField({ name: 'available' }))
    }
    app.save(invertersCol)

    // Backfill idempotente: registros existentes passam a contar como disponíveis.
    try {
      app.db().newQuery('UPDATE pv_modules SET available = 1 WHERE available IS NULL').execute()
      app.db().newQuery('UPDATE pv_inverters SET available = 1 WHERE available IS NULL').execute()
    } catch (e) {
      console.log('Aviso ao preencher status inicial dos catálogos:', e)
    }
  },
  (app) => {
    const modulesCol = app.findCollectionByNameOrId('pv_modules')
    if (modulesCol.fields.getByName('available')) {
      modulesCol.fields.removeByName('available')
    }
    app.save(modulesCol)

    const invertersCol = app.findCollectionByNameOrId('pv_inverters')
    if (invertersCol.fields.getByName('available')) {
      invertersCol.fields.removeByName('available')
    }
    app.save(invertersCol)
  },
)
