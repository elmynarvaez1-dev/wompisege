# Wompi checkout (réplica de https://wompi-6f95eeb5.vercel.app/)

Misma interfaz oscura, mismas rutas y mismo comportamiento. Node sin dependencias.
Funciona en local (`server.js`) y en Vercel como función serverless (`api/index.js`).

## Local

- Doble clic en `iniciar.bat`, o `node server.js` dentro de esta carpeta.
- Abre **http://127.0.0.1:3000/** (pagar) y **http://127.0.0.1:3000/settings** (ajustes).
- Contraseña de ajustes por defecto: **`wompi2026`** → se cambia en `.env` (`SETTINGS_PASSWORD`).
- Las llaves se guardan en `data/settings.json` y **nunca salen del servidor** (la página solo
  recibe `env`, `base`, `ready` y un hint de la llave pública).

## Subir a Vercel (por GitHub)

Estructura para Vercel (sin rewrites, cada endpoint es su propia función):

```
index.html            → /            (página Pagar, estática)
settings.html         → /settings    (Ajustes, estática; cleanUrls en vercel.json)
api/health.js         → /api/health
api/config.js         → /api/config
api/pay.js            → /api/pay
api/settings/index.js → /api/settings (GET / PUT / DELETE)
api/settings/unlock.js→ /api/settings/unlock
api/settings/lock.js  → /api/settings/lock
lib/app.js            → lógica compartida
server.js             → solo para uso local
vercel.json           → { cleanUrls: true, trailingSlash: false }
```

1. Crea un repositorio en GitHub y sube **solo**:
   `index.html`, `settings.html`, `api/`, `lib/`, `server.js`, `vercel.json`, `package.json`, `iniciar.bat`, `README.md`, `.env.example`, `.gitignore`.
   - `.gitignore` ya excluye `.env` y `data/` (ahí estan las llaves): **no los subas**.
2. En Vercel: **Add New → Project → Import** el repo. Framework: *Other*. No hace falta build command.
3. En **Settings → Environment Variables** agrega:
   - `SETTINGS_PASSWORD` = tu contraseña de ajustes
   - `WOMPI_ENV` = `production` (o `sandbox`)
   - `WOMPI_PUBLIC_KEY` = `pub_prod_...`
   - `WOMPI_PRIVATE_KEY` = `prv_prod_...`
   - `WOMPI_INTEGRITY_SECRET` = `prod_integrity_...`
   - `WOMPI_EVENTS_SECRET` = (opcional)
   - `SESSION_SECRET` = (opcional, texto aleatorio largo)
4. Deploy. Importante: después de subir cambios, Vercel debe mostrar las funciones `api/health`, `api/config`, `api/pay`, `api/settings`, `api/settings/unlock`, `api/settings/lock` y las páginas `/` y `/settings`.

Notas para Vercel:
- Sin base de datos, las llaves salen de las **Environment Variables** y el boton "Guardar" / "Borrar"
  de Ajustes responde con un aviso (no hay disco persistente).
- Si quieres que "Guardar" en Ajustes persista en la nube, conecta **Vercel KV / Upstash Redis**
  al proyecto (`KV_REST_API_URL` y `KV_REST_API_TOKEN`): el servidor los detecta automaticamente y
  guarda las llaves en la clave `wompi:settings`.
- La sesión de Ajustes es una cookie firmada (`HttpOnly; SameSite=Lax; Secure` en HTTPS), así que
  funciona entre invocaciones serverless sin memoria compartida.

## Rutas

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/` | Página **Pagar** (monto en centavos, tarjeta, cuotas, email) |
| GET | `/settings` | **Ajustes**: pide contraseña; luego edita/borra llaves y bloquea la sesión |
| GET | `/api/health` | `{ ok, env, base, ready, publicKeyHint }` |
| GET | `/api/config` | `{ env, base, ready, publicKeyHint }` |
| POST | `/api/pay` | `{ amount, card_number, exp_month, exp_year, cvc, installments, email }` |
| POST | `/api/settings/unlock` | `{ password }` → cookie `wompi_settings_session` |
| POST | `/api/settings/lock` | Cierra la sesión de ajustes |
| GET | `/api/settings` | Devuelve las llaves (requiere sesión) |
| PUT | `/api/settings` | Guarda `{ env, publicKey, privateKey, integritySecret, eventsSecret }` |
| DELETE | `/api/settings` | Borra las llaves (requiere sesión y `Content-Type: application/json`) |

## Flujo de `/api/pay`

1. Valida `amount` (mínimo 150000 centavos = $1.500 COP).
2. `POST https://{env}.wompi.co/v1/tokens/cards` con la llave pública (tokeniza en el servidor).
3. `GET /v1/merchants/{publicKey}` para el `acceptance_token` (un solo uso).
4. Firma `SHA256(reference + amount_in_cents + "COP" + integritySecret)`.
5. `POST /v1/transactions` con la llave privada, `payment_method: { type: "CARD", token, installments }`,
   `is_three_ds: false` y `billing_data` (necesario para que el adquirente apruebe).
6. Responde `{ ok, transaction, card: { brand, last_four }, wompi_request_sent, wompi_response }`;
   la página muestra estado, mensaje, tarjeta, `is_three_ds`, `three_ds_auth`, el POST enviado y la respuesta completa.

Los errores de tokenización se devuelven como `{ step: "tokenize", error: <respuesta Wompi> }` (HTTP 400),
igual que en el despliegue original.

## Seguridad

- En local escucha en `127.0.0.1` (`HOST`/`PORT` en `.env`).
- `data/settings.json` y `.env` contienen secretos en texto plano: no los compartas ni los subas a un repo.
- Las llaves fueron pegadas en un chat con anterioridad: **rótalas en Wompi** y vuelve a guardarlas.
