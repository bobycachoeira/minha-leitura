/// <reference path="../pb_data/types.d.ts" />
/** Renova a sessão por mais tempo e evita logouts a cada 7 dias. */
migrate(
  (app) => {
    const users = app.findCollectionByNameOrId('users')
    users.authToken.duration = 2592000
    app.save(users)
  },
  (app) => {
    const users = app.findCollectionByNameOrId('users')
    users.authToken.duration = 604800
    app.save(users)
  },
)
