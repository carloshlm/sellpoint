# SellPoint — Vistas y Acciones del Usuario

> Mapa completo de **todas las vistas** del sistema con wireframe ASCII, descripción, acciones disponibles y permisos requeridos.

> **Convención:** los wireframes son **ilustrativos**, no diseños finales. Sirven para entender estructura, jerarquía y elementos por pantalla.

---

## Tabla de Contenidos

1. [Convenciones](#1-convenciones)
2. [Layout Global Autenticado](#2-layout-global-autenticado)
3. [Vistas Públicas](#3-vistas-públicas)
   - 3.1 Login
   - 3.2 Registro de Tenant
   - 3.3 Verificar Email
   - 3.4 Recuperar Password
4. [Onboarding](#4-onboarding)
5. [Dashboard](#5-dashboard)
6. [Catálogo](#6-catálogo)
   - 6.1 Productos — Lista
   - 6.2 Producto — Detalle / Form
   - 6.3 Editor de Schema
   - 6.4 Importar desde Excel
   - 6.5 Carga rápida (escanear el anaquel)
   - 6.6 Servicios — Lista y alta
7. [Almacenes](#7-almacenes)
8. [Movimientos](#8-movimientos)
   - 8.1 Entrada
   - 8.2 Salida
   - 8.3 Traspasos en Tránsito
   - 8.4 Inventario Físico
   - 8.5 Histórico de Movimientos / Kardex
   - 8.6 Listados por serie
   - 8.7 Documento
9. [Punto de Venta (POS)](#9-punto-de-venta-pos)
   - 9.1 Pantalla principal de venta
   - 9.2 Modal de cobro
   - 9.3 Historial de ventas
   - 9.4 Cierre de caja
   - 9.5 Cotización
10. [Reportes](#10-reportes)
11. [Sistema](#11-sistema)
    - 11.1 Usuarios
    - 11.2 Roles y Permisos
    - 11.3 Mi perfil

---

## 1. Convenciones

| Símbolo | Significado |
|---|---|
| `[Texto]` | Botón |
| `(Texto)` | Input / campo de formulario |
| `{Texto}` | Variable / dato dinámico |
| `▼` | Dropdown |
| `☑` / `☐` | Checkbox |
| `🔍` | Búsqueda |
| `📷` | Cámara / escáner |
| `🖨` | Impresora |
| `⚠️` | Alerta |

**Permisos:** cada vista indica qué roles tienen acceso. Los permisos granulares se listan en [CASOS_DE_USO.md § 2](CASOS_DE_USO.md#2-matriz-de-permisos).

---

## 2. Layout Global Autenticado

```
┌────────────────────────────────────────────────────────────────────────┐
│  🏪 SellPoint   {Tenant: Farmacia Arcangel Uriel}   🔔  👤 {Nombre} ▼  │
├──────────────┬─────────────────────────────────────────────────────────┤
│              │                                                         │
│  📊 Dashboard│                                                         │
│              │                                                         │
│  📦 Catálogo │              CONTENIDO DE LA VISTA                      │
│   └ Productos│                                                         │
│   └ Servicios│                                                         │
│   └ Schema   │                                                         │
│              │                                                         │
│  🏬 Almacenes│                                                         │
│              │                                                         │
│  🔄 Movimientos                                                        │
│   └ Entradas │                                                         │
│   └ Salidas  │                                                         │
│   └ Traspasos│                                                         │
│   └ Inv.Físico                                                         │
│   └ Próx. a vencer                                                     │
│              │                                                         │
│  🛒 Punto de venta                                                     │
│   └ Venta    │  ← pos:sell                                             │
│   └ Cotización  ← pos:quote (F4)                                       │
│   └ Historial│  ← pos:view (F4)                                        │
│              │                                                         │
│  📈 Reportes │                                                         │
│              │                                                         │
│  ⚙️ Sistema  │                                                         │
│   └ Usuarios │                                                         │
│   └ Roles    │                                                         │
│              │                                                         │
└──────────────┴─────────────────────────────────────────────────────────┘
```

**Elementos comunes:**
- **Header:** logo, nombre del tenant, notificaciones, menú de usuario (Mi perfil, Cerrar sesión).
- **Sidebar:** menú colapsable. Solo se muestran las secciones a las que el rol tiene acceso.
- **Breadcrumbs** en la parte superior del contenido cuando aplique.
- **Toasts** para feedback (éxito, error, advertencia).
- **Responsive:** sidebar colapsa a hamburger menu en pantallas < 768px.

---

## 3. Vistas Públicas

### 3.1 Login

**Ruta:** `/login` · **Acceso:** público

```
┌──────────────────────────────────────────┐
│              🏪 SellPoint                │
│                                          │
│         Inicia sesión en tu cuenta       │
│                                          │
│   Email                                  │
│   (___________________________________)  │
│                                          │
│   Password                               │
│   (___________________________________)  │
│                                          │
│   ☐ Recordarme                          │
│                                          │
│          [    Iniciar sesión    ]        │
│                                          │
│   ¿Olvidaste tu password?                │
│   ¿No tienes cuenta? Regístrate          │
│                                          │
└──────────────────────────────────────────┘
```

**Acciones:**
- Iniciar sesión
- Ir a recuperación de password
- Ir a registro

**Después de la contraseña (F10-PASSKEY, 2026-12-22).** Con una passkey registrada, la misma
ruta muestra «Confirma que eres tú» y abre sola la ventana del equipo; abajo, «Usar un código
de respaldo». Si su administrador se la exige y no tiene (F10-PASSKEY-03), muestra «Registra
tu passkey»: explica quién la pide, pide un nombre y abre la ventana del equipo al presionar
«Registrar mi passkey». Los 10 códigos salen ahí mismo y el panel abre con «Ya los guardé».

**Equipo sin autorizar (F10-PASSKEY-05, 2026-12-22).** Si a la persona se le limitó a los equipos
autorizados y este no lo es, después de la contraseña sale «Este equipo necesita autorización»
con un código de 4 números y qué hacer con él. «Volver a entrar» regresa al formulario con el
correo puesto; la contraseña se pide otra vez.

---

### 3.2 Registro de Tenant

**Ruta:** `/register` · **Acceso:** público

```
┌──────────────────────────────────────────┐
│         Crea tu cuenta SellPoint         │
│                                          │
│   Nombre del negocio                     │
│   (___________________________________)  │
│                                          │
│   Tu email                               │
│   (___________________________________)  │
│                                          │
│   Password                               │
│   (___________________________________)  │
│   ✓ 12+ caracteres                       │
│   ✗ Mayúscula                            │
│   ✓ Número                               │
│   ✓ Símbolo                              │
│                                          │
│   Confirmar password                     │
│   (___________________________________)  │
│                                          │
│   ☐ Acepto términos y privacidad        │
│                                          │
│          [    Crear cuenta    ]          │
│                                          │
│   ¿Ya tienes cuenta? Iniciar sesión      │
└──────────────────────────────────────────┘
```

**Acciones:**
- Validación en vivo de fortaleza de password
- Crear cuenta (envía email de verificación)

---

### 3.3 Verificar Email

**Ruta:** `/verify?token=xxx` · **Acceso:** público

```
┌──────────────────────────────────────────┐
│              ✅ Verificado                │
│                                          │
│   Tu cuenta ha sido verificada.          │
│   Vamos a configurar tu negocio.         │
│                                          │
│          [   Comenzar setup   ]          │
└──────────────────────────────────────────┘
```

Si el token expiró:
```
┌──────────────────────────────────────────┐
│              ⚠️ Token expirado            │
│                                          │
│   El link expiró. Solicita uno nuevo.    │
│                                          │
│          [  Reenviar email   ]           │
└──────────────────────────────────────────┘
```

---

### 3.4 Recuperar Password

**Rutas:** `/forgot-password` y `/reset-password?token=xxx` · **Acceso:** público

```
┌──────────────────────────────────────────┐
│         Recuperar password               │
│                                          │
│   Ingresa tu email y te enviaremos       │
│   un link para resetear tu password.     │
│                                          │
│   Email                                  │
│   (___________________________________)  │
│                                          │
│         [   Enviar link   ]              │
└──────────────────────────────────────────┘
```

---

## 4. Onboarding

**Ruta:** `/onboarding` · **Acceso:** TenantAdmin recién verificado

Wizard de 4 pasos. Indicador de progreso arriba.

> **Tipo de negocio (F10-BIZTYPE-05, 2026-11-28).** Hoy el asistente tiene tres pasos
> (negocio, sucursal y tema) en `?step=1..3`. En el paso 1, justo debajo de **País**, va
> **Tipo de negocio** («Elige el tipo de tu negocio»), con las opciones de
> `businessTypesFor(country)`: México trece, Canadá y Estados Unidos diez, los demás países
> trece, y todas terminan en «Otro». Es obligatorio para continuar («Este campo es
> obligatorio»); si el país cambia y el tipo elegido no está en la lista nueva, el campo se
> vacía. Hint: «Si el tuyo no aparece, elige «Otro». Puedes cambiarlo después en Mi perfil.»
> El código viaja en el mismo `PATCH /tenants/me` del paso.

```
┌────────────────────────────────────────────────┐
│  ●━━━━━○━━━━━○━━━━━○                          │
│  Paso 1/4: Datos del negocio                   │
│                                                │
│   Razón social                                 │
│   (_______________________________________)    │
│                                                │
│   RFC / RUT                                    │
│   (_______________________________________)    │
│                                                │
│   Dirección fiscal                             │
│   (_______________________________________)    │
│                                                │
│   Zona horaria                                 │
│   ▼ America/Mexico_City                        │
│                                                │
│   Moneda operacional                           │
│   ┌────────────────────────────┐              │
│   │  MXN — Peso mexicano  ▾   │              │
│   │  ─────────────────────    │              │
│   │  MXN — Peso mexicano      │              │
│   │  USD — Dólar estadounidense│              │
│   └────────────────────────────┘              │
│   ⚠️ Esta moneda aplica a TODO el inventario  │
│      y ventas del negocio. No se puede cambiar │
│      una vez que registres movimientos.        │
│                                                │
│              [Atrás]  [Continuar]              │
└────────────────────────────────────────────────┘
```

**Paso 2: Campos de tu catálogo**

> **Actualizado por la LEY de genericidad (2026-08-16):** el selector de rubros
> (Farmacia / Ferretería / Abarrotes) desapareció de este paso. SellPoint **no trae
> campos definidos para ningún giro** — el negocio nombra los suyos. Las plantillas
> sugeridas por rubro (Layouts) son una funcionalidad posterior y opcional
> (IMPLEMENTACION.md § Fase 9.0).

```
┌────────────────────────────────────────────────┐
│  ○━━━━━●━━━━━○━━━━━○                          │
│  Paso 2/4: Campos de tu catálogo               │
│                                                │
│  Tus productos ya tienen lo esencial:          │
│  Código, Nombre, Precio, Costo, Unidad base.   │
│                                                │
│  Agrega los campos propios de tu negocio:      │
│                                                │
│   ┌──────────────────────────────────────┐    │
│   │ (Nombre del campo)  ▼ Tipo   [+ Agregar]│  │
│   └──────────────────────────────────────┘    │
│                                                │
│   • {campos agregados hasta ahora}             │
│                                                │
│   Puedes hacerlo después desde Catálogo →      │
│   Schema.                                      │
│                                                │
│      [Atrás]  [Definir después]  [Continuar]   │
└────────────────────────────────────────────────┘
```

**Pasos 3 y 4:** crear primer almacén, invitar usuarios (opcional).

---

> **Provincia o estado (F4-TAX-18, 2026-09-06):** al elegir Canadá o Estados Unidos el
> paso 1 muestra un select «Provincia o territorio» / «Estado» con el nombre oficial,
> obligatorio ahí y ausente para el resto del mundo; cambiar de país lo vacía. Con él, al
> Terminar se siembra el catálogo fiscal del negocio (F4-TAX-19).
>
> **Registro fiscal por país (F1-TAXID, 2026-09-10):** el campo «Identificación fiscal
> (RFC)» / «(GST/HST No.)» trae el hint «Por ejemplo ABC010101AB1» del país elegido, al
> salir del campo el valor se normaliza (mayúsculas, separadores en su lugar) y un valor
> que no cumple la regla del país detiene «Continuar» con «Escribe una identificación
> fiscal válida para tu país, como …». Sin hint ni regla donde no hay fuente oficial (NI,
> PA, BZ). CUIT, RUT y CNPJ también verifican su dígito.

## 5. Dashboard

**Ruta:** `/dashboard` · **Acceso:** todos los roles autenticados (contenido varía)

```
┌─────────────────────────────────────────────────────────────┐
│  Dashboard — {Hoy 17 May 2026}                              │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│  ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐           │
│  │ Ventas  │ │Productos│ │ Stock   │ │Almacenes│           │
│  │  hoy    │ │ activos │ │  bajo   │ │ activos │           │
│  │ $12,540 │ │  1,250  │ │   23    │ │    3    │           │
│  └─────────┘ └─────────┘ └─────────┘ └─────────┘           │
│                                                             │
│  ┌──────────────────────────┐  ┌────────────────────────┐  │
│  │  Ventas últimos 30 días  │  │  Productos bajo stock  │  │
│  │                          │  │  ──────────────────    │  │
│  │   📈 (gráfico de área)   │  │  • Paracetamol 500mg   │  │
│  │                          │  │  • Ibuprofeno 400mg    │  │
│  │                          │  │  • Amoxicilina 500mg   │  │
│  │                          │  │  ...                   │  │
│  └──────────────────────────┘  └────────────────────────┘  │
│                                                             │
│  ┌──────────────────────────┐  ┌────────────────────────┐  │
│  │  Movimientos recientes   │  │   Atajos rápidos       │  │
│  │  ──────────────────      │  │   [Nueva venta]        │  │
│  │  • 14:30 Entrada factura │  │   [Nuevo producto]     │  │
│  │  • 13:15 Venta #4521     │  │   [Inventario físico]  │  │
│  │  • 12:00 Traspaso A→B    │  │                        │  │
│  └──────────────────────────┘  └────────────────────────┘  │
└─────────────────────────────────────────────────────────────┘
```

**Acciones por rol:**

| Rol | Ve KPIs | Ventas | Stock bajo | Atajos |
|---|:-:|:-:|:-:|---|
| TenantAdmin | ✅ | ✅ | ✅ | Todos |
| Manager | ✅ | ✅ | ✅ | Sin "Crear usuario" |
| POS_Seller | Solo ventas | ✅ | ❌ | Solo "Nueva venta" |
| Viewer | ✅ | ✅ | ✅ | Solo ver reportes |

---

## 6. Catálogo

### 6.1 Productos — Lista

**Ruta:** `/catalog/products` · **Permiso:** `products:read`

```
┌────────────────────────────────────────────────────────────────┐
│  Catálogo > Productos                                          │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│  🔍 (Buscar SKU, nombre, código de barras...)                  │
│                                                                │
│  ▼ Filtros: Forma farmacéutica · Laboratorio · Stock bajo     │
│                                                                │
│  [📥 Importar Excel]   [➕ Nuevo producto]   [📤 Exportar]    │
│                                                                │
│  ┌────────────────────────────────────────────────────────┐   │
│  │ SKU       │ Nombre              │ Precio │ Stock │ ⋮  │   │
│  ├────────────────────────────────────────────────────────┤   │
│  │ PAR-500   │ Paracetamol 500mg   │ $15.00 │  120  │ ⋮  │   │
│  │ IBU-400   │ Ibuprofeno 400mg    │ $22.50 │   ⚠5  │ ⋮  │   │
│  │ AMX-500   │ Amoxicilina 500mg   │ $45.00 │   80  │ ⋮  │   │
│  │ ...                                                    │   │
│  └────────────────────────────────────────────────────────┘   │
│                                                                │
│  ◄ 1 2 3 ... 25 ►            Mostrando 1-20 de 1,250          │
└────────────────────────────────────────────────────────────────┘
```

**Acciones disponibles por rol:**

| Acción | TenantAdmin | Manager | Otros |
|---|:-:|:-:|:-:|
| Buscar y filtrar | ✅ | ✅ | ✅ (lectura) |
| Crear producto | ✅ | ✅ | ❌ |
| Editar producto (`⋮ → Editar`) | ✅ | ✅ | ❌ |
| Ver detalle (`⋮ → Ver`) | ✅ | ✅ | ✅ |
| Ver kardex (`⋮ → Kardex`) | ✅ | ✅ | ✅ |
| Eliminar (`⋮ → Eliminar`) | ✅ | ❌ | ❌ |
| Importar Excel | ✅ | ✅ | ❌ |
| Exportar Excel | ✅ | ✅ | ✅ |

---

### 6.2 Producto — Detalle / Form

**Rutas:** `/catalog/products/new` y `/catalog/products/{id}` · **Permiso:** `products:manage`

**Modo creación** — solo tab "Información" hasta guardar:

```
┌────────────────────────────────────────────────────────────────┐
│  Catálogo > Productos > Nuevo                                  │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│  ─── Datos generales ─────────────────────────────────         │
│                                                                │
│   SKU *                       Stock mínimo                     │
│   (___________________)       (_____)                          │
│                                                                │
│   Nombre comercial *                                           │
│   (_________________________________________________)         │
│                                                                │
│   Unidad base *               ¿Producto compuesto?            │
│   ▼ Mililitro (ml)            ☐ Este producto se prepara      │
│                                  a partir de otros del         │
│                                  catálogo (kit, lente, etc.)   │
│                                                                │
│  ─── Campos personalizados del tenant ───────────────         │
│                                                                │
│   Sustancia activa *                                           │
│   (_________________________________________________)         │
│                                                                │
│   Laboratorio *                                                │
│   ▼ Seleccionar...                                            │
│                                                                │
│   {resto de campos dinámicos según el schema del tenant}      │
│                                                                │
│                            [Cancelar]  [Guardar producto]      │
└────────────────────────────────────────────────────────────────┘
```

**Modo edición** — tabs: `[Información] [Presentaciones] [Composición]* [Stock por almacén] [Kardex]`
*(la pestaña "Composición" aparece solo si el producto es compuesto)*

---

> **Impuesto (F4-TAX-15, 2026-09-06):** el alta y la edición de producto, servicio y
> estudio llevan un select «Impuesto» con la opción «Predeterminado del negocio (IVA 16%)»
> (= NULL) y los grupos activos del negocio; guardar sin tocarlo manda `null`. La misma
> columna `impuesto` (EN `tax`) viaja en las plantillas de Excel: vacío hereda el default,
> un código lo fija, uno desconocido es error de fila.
>
> **La base del costo (F9-COSTMODE-10, 2026-09-11):** la etiqueta del costo en producto,
> servicio y estudio dice en qué base captura el negocio — «Costo (sin impuesto)» o
> «Costo (con impuesto incluido)», según el ajuste de Mi perfil › Impuestos— con una ayuda
> que lo explica; el número viaja tal cual (el web no convierte). Los diálogos de
> importación aclaran bajo el paso 1 en qué base va la columna «costo». La entrada manual
> lo dice en el encabezado de «Costo unitario» y, confirmada, muestra «Costo sin impuesto»
> cuando difiere. El estimado del compuesto y el valor del reporte de existencias llevan
> la nota «sin impuesto».

#### Tab "Presentaciones" — tabla inline simple

```
┌──────────────────────────────────────────────────────────────────────────┐
│  Leche Lala — Presentaciones                                             │
├──────────────────────────────────────────────────────────────────────────┤
│                                                                          │
│   Unidad base: ml (mililitros, categoría 'volume')                       │
│   Stock actual: 4,500 ml  ≈  4.5 cajas de 1L  ≈  22 vasos de 200ml       │
│                                                                          │
│  ┌────────────────────────────────────────────────────────────────────┐ │
│  │ Nombre    │ Factor→ml │🛒│💵│Default│🔢Solo enteros │ Precio │ ✕ │ │
│  ├────────────────────────────────────────────────────────────────────┤ │
│  │ Caja 1L   │  1,000   │✅│✅│   ◉   │  ☑ (override) │ $35.00 │ ✕ │ │
│  │ Vaso 200ml│    200   │❌│✅│   ○   │  ☐            │ $12.00 │ ✕ │ │
│  │ Granel/ml │      1   │❌│❌│   ○   │  ☐            │   —    │ ✕ │ │
│  └────────────────────────────────────────────────────────────────────┘ │
│                                                                          │
│   [ + Agregar presentación ]                                             │
│                                                                          │
│   ℹ️ "Solo enteros" controla si el POS y movimientos permiten decimales │
│      en esta presentación. Default según categoría de la unidad base:    │
│      • count (pastillas) → ☑ siempre                                    │
│      • volume/weight/length → ☐ pero se puede activar manualmente       │
│                                                                          │
│                                              [Cancelar]  [Guardar]       │
└──────────────────────────────────────────────────────────────────────────┘
```

**Acciones:**
- Agregar presentación → fila inline editable. Submit valida factor > 0 y nombre único por producto.
- Marcar "Default": radio, una sola por producto. Es la que aparece pre-seleccionada en POS.
- Toggle "🔢 Solo enteros": viene pre-marcado según la categoría de la unidad base; el TenantAdmin puede activarlo manualmente para presentaciones cerradas (paquetes, frascos, rollos).
- Eliminar presentación: bloqueado si hay ventas históricas que la referencian (mensaje claro con CTA "Marcar como inactiva").

**Casos de uso relacionados:** [CU-CAT-05](CASOS_DE_USO.md#cu-cat-05--definir-presentaciones-de-un-producto).

---

#### Tab "Composición" — editor inline para productos compuestos

> Aparece **solo** si el producto tiene `is_composite = true`.
>
> **Vocabulario neutro (LEY de genericidad):** *composición* y *componente*, nunca
> *receta* ni *ingrediente*. El ejemplo de abajo es una óptica; el mismo editor sirve a
> una ferretería que arma kits o a una cafetería que prepara bebidas.

```
┌────────────────────────────────────────────────────────────────────┐
│  Lente terminado monofocal — Composición                           │
├────────────────────────────────────────────────────────────────────┤
│                                                                    │
│   🔍 (Buscar producto del catálogo para agregar como componente)   │
│                                                                    │
│  ┌──────────────────────────────────────────────────────────────┐ │
│  │ Componente                   │ Cantidad │ Unidad │ Merma │ ✕ │ │
│  ├──────────────────────────────────────────────────────────────┤ │
│  │ Armazón acetato clásico      │    (1)   │ unidad │ (0%)  │ ✕ │ │
│  │ Cristal CR-39 antirreflejo   │    (2)   │ unidad │ (5%)  │ ✕ │ │
│  │ Estuche rígido               │    (1)   │ unidad │ (0%)  │ ✕ │ │
│  └──────────────────────────────────────────────────────────────┘ │
│                                                                    │
│  ─── Resumen en vivo ───────────────────────────                  │
│                                                                    │
│   💵 Costo estimado:    $480.00                                    │
│      • Armazón (1 × $260.00):  $260.00                             │
│      • Cristal (2 × $100.00):  $200.00                             │
│      • Estuche (1 × $20.00):    $20.00                             │
│                                                                    │
│   📦 Alcanza para:  18 unidades                                   │
│      ⚠ Limitado por: Cristal CR-39 (38 en stock ÷ 2 por unidad)   │
│                                                                    │
│   💰 Precio de venta sugerido (margen 70%):  $816.00               │
│                                                                    │
│                                  [Cancelar]  [Guardar composición] │
└────────────────────────────────────────────────────────────────────┘
```

**Acciones:**
- Buscar componente: autocompletado server-side. Muestra nombre + `base_unit` + stock global.
- Agregar componente: fila inline. Cantidad **por UNA unidad** del compuesto. Unidad **pre-cargada y no editable** desde el `base_unit` del componente. Merma % opcional (default 0).
- Quitar componente: ✕ inline.
- Guardar: valida que no haya recursión (un producto no puede ser componente de sí mismo, ni directa ni indirectamente). Mensaje claro si la hay.

**Filosofía UX:** sin wizards, sin pasos, sin drag-and-drop. Solo una tabla editable y un picker. **El TenantAdmin no debería necesitar entrenamiento para usar esto.**

**Casos de uso relacionados:** [CU-CAT-06](CASOS_DE_USO.md#cu-cat-06--definir-la-composición-de-un-producto-compuesto-bom).

---

### 6.3 Editor de Schema (campos de cualquier catálogo)

**Ruta:** `/catalog/schema` · **Permiso:** `catalogs:manage` (solo TenantAdmin)

> **Actualizado en la atomización de F2 (2026-08-16):** sin versiones ni publicación —
> editor simple con guardas (decisión de Carlos; el mockup previo con "v2/publicar/
> historial/migrar" quedó obsoleto). Edita los campos de **cualquier** catálogo: el de
> Productos o un subcatálogo del tenant.

```
┌────────────────────────────────────────────────────────────────┐
│  Catálogo > Schema                                             │
├────────────────────────────────────────────────────────────────┤
│  Catálogo: ▼ Catálogo de Productos      [+ Nuevo subcatálogo]  │
│                                                                │
│  ┌──────────────────────────┐  ┌─────────────────────────┐    │
│  │  CAMPOS ESTÁNDAR (fijos) │  │  PREVISUALIZACIÓN       │    │
│  │  Código (SKU) · Nombre   │  ├─────────────────────────┤    │
│  │  Precio · Costo · Unidad │  │ Código (SKU) *          │    │
│  ├──────────────────────────┤  │ (_______________)       │    │
│  │  CAMPOS PERSONALIZADOS   │  │ Sustancia activa *      │    │
│  │                          │  │ (_______________)       │    │
│  │ ☰ Sustancia activa  ✏️ 🗑│  │ Laboratorio *           │    │
│  │   texto · requerido      │  │ ▼ Seleccionar...        │    │
│  │ ☰ Laboratorio  ✏️ 🗑     │  │ {campos según el        │    │
│  │   lookup → Laboratorios  │  │  catálogo elegido}      │    │
│  │ ☰ Registro SSA  ✏️ 🗑    │  │                         │    │
│  │   texto · opcional       │  │                         │    │
│  │ [+ Agregar campo]        │  │                         │    │
│  └──────────────────────────┘  └─────────────────────────┘    │
└────────────────────────────────────────────────────────────────┘
```

**Acciones (solo TenantAdmin):**
- Selector de catálogo + crear subcatálogo nuevo
- ➕ Agregar campo (etiqueta, tipo **Texto / Numérico / Lookup** con catálogo destino, requerido)
- ✏️ Editar etiqueta/requerido/orden
- 🗑 Quitar campo **con guardas**: con datos pide confirmación explícita ("N registros tienen este campo; se ocultará, no se borra") y lo archiva recuperable; cambiar el tipo con datos está bloqueado
- Los campos estándar se muestran fijos, sin controles de edición
- Los cambios aplican al guardar cada campo — sin versiones, sin publicación

---

### 6.4 Importar desde Excel

**Modal sobre `/catalog/products`** · **Permiso:** `products:manage`

```
┌──────────────────────────────────────────────┐
│  Importar productos desde Excel              │
├──────────────────────────────────────────────┤
│                                              │
│  1. Descarga la plantilla con los campos     │
│     del schema activo:                       │
│     [📥 Descargar plantilla]                │
│                                              │
│  2. Llena la plantilla y súbela:             │
│     ┌──────────────────────────────────┐    │
│     │   📁 Arrastra archivo aquí       │    │
│     │   o haz click para seleccionar   │    │
│     └──────────────────────────────────┘    │
│                                              │
│  3. Validación previa:                       │
│     ✓ 245 filas válidas                     │
│     ⚠ 3 filas con error → [Ver detalles]    │
│                                              │
│  ☐ Saltar las filas con error e importar    │
│    solo las válidas                          │
│                                              │
│             [Cancelar]  [Importar 245]       │
└──────────────────────────────────────────────┘
```

---

### 6.5 Carga rápida (escanear el anaquel)

**Ruta:** `/catalog/products/quick` · **Permiso:** `products:manage`

> **Nuevo en F10-QUICKCAT (2026-09-16):** el tercer camino para cargar el catálogo inicial, entre el formulario (uno por uno) y la planilla (fuera de la app). Se escanea, el sistema pone el nombre desde el **catálogo global de códigos de barras** (953,969 productos) y la persona solo pone el precio. Lo que el catálogo no conozca se captura a mano y **se aporta**, sellado con el negocio que lo registró, para que el siguiente ya lo encuentre.

```
┌────────────────────────────────────────────────────────────────┐
│  Carga rápida                            [Volver a Productos]  │
│ ┌────────────────────────────────────────────────────────────┐ │
│ │  Escanea, pon el precio y da de alta                       │ │
│ │                                                            │ │
│ │  Código de barras                                          │ │
│ │  ┌──────────────────────────────────┐   [📷] con la cámara │ │
│ │  │ Escanea o teclea y presiona Enter│                      │ │
│ │  └──────────────────────────────────┘                      │ │
│ │  Cada código agrega una línea. En el precio, Enter te      │ │
│ │  devuelve aquí para el siguiente.                          │ │
│ │                                                            │ │
│ │  │ Código          │ Nombre del producto │ Precio de venta │ │
│ │  ├─────────────────┼─────────────────────┼─────────────────┤ │
│ │  │ 7509999000105   │ [Jabón de lavanda ] │ [$ 35.00   MXN] │ │
│ │  │ «Nuevo para     │                     │                 │ │
│ │  │  todos»         │                     │                 │ │
│ │  │ Se sumará al    │                     │                 │ │
│ │  │ catálogo compar.│                     │                 │ │
│ │  ├─────────────────┼─────────────────────┼─────────────────┤ │
│ │  │ 7501011167650   │ [Sabritas 110 G   ] │ [$ 19.00   MXN] │ │
│ │  │ «Nombre         │                     │                 │ │
│ │  │  sugerido»      │                     │                 │ │
│ │  │ Sabritas,PepsiCo│                     │                 │ │
│ │  └─────────────────┴─────────────────────┴─────────────────┘ │
│ │                                                            │ │
│ │  [Dar de alta 2 productos] [Descartar]  2 de 100 líneas    │ │
│ │  Los nombres sugeridos provienen de Open Food Facts,       │ │
│ │  bajo licencia ODbL.                                       │ │
│ └────────────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────┘
```

**La regla que ordena el diseño:** el escaneo nunca espera a la pantalla, y la pantalla nunca le roba el foco a quien está tecleando.

| Comportamiento | Por qué |
|---|---|
| La fila se pinta en el mismo tick del Enter, **arriba** | Un escaneo que desaparece no deja rastro: la persona sigue escaneando y se entera al final, contando |
| Cola serial de consultas | Dos en vuelo se pisan y una línea se pierde; misma lección que el buscador del mostrador |
| El foco va al **precio** si hubo nombre, al **nombre** si no | Lo único que falta en cada caso |
| El foco NO se mueve si alguien escribe, **ni siquiera en el campo de escaneo** | Con la pistola en la mano el siguiente código ya está entrando; robar el cursor lo parte en dos campos |
| Enter en el precio devuelve al escáner | Es lo que hace viable escanear 80 productos seguidos |
| El mismo código dos veces no duplica | Lleva el foco a su precio: volver a escanear es corregir, no agregar |
| Solo entra lo que un lector puede entregar: **dígitos, de 6 a 14** | Es la misma regla con la que el mostrador reconoce un código de barras. Un producto dado de alta con un código que el mostrador no reconoce no se encuentra escaneando. Lo rechazado se queda en el campo para corregirlo |
| Con otro escaneo en la cola, el foco **no se mueve** | Con la pistola en la mano el siguiente código ya está entrando; moverlo mandaría ese código dentro de un campo de precio |
| El campo del código es un **formulario**, y ahí está el arreglo | En Android, con el teclado activo, el navegador reporta las teclas de hardware como `keyCode 229` / `key: "Unidentified"` — el 229 del IME. Un `onKeyDown` que compara contra «Enter» nunca se entera, y no se arregla comparando mejor. El envío del formulario sí se dispara en todos lados. El `onKeyDown` se queda para el escritorio y corta el envío, así que un Enter nunca agrega dos líneas |
| El código también se agrega con un **botón**, sin Enter | En un teclado de teléfono la tecla de retorno a veces es «Listo», a veces cierra el teclado y a veces no está: quien teclea el código a mano se quedaba sin forma de agregarlo. El campo además pide teclado numérico (`inputMode`) |
| El ejemplo del nombre y un nombre bloqueado **se ven distintos** | Se veían iguales, los dos en gris. Bloqueado: fondo gris y texto NEGRO, porque es contenido de verdad y lo único que no se puede es editarlo. Vacío: fondo blanco y el ejemplo en un gris claramente más tenue |
| **El lector dispara aunque el cursor esté en otro campo** | Al escanear, el foco va al precio; si en vez de teclearlo se pasa la pistola por el siguiente producto, ese código entraba EN EL PRECIO. Se escucha el teclado del documento: si lo escrito es un código válido **y** llegó a velocidad de máquina, el campo recupera lo que tenía y el código entra por donde debía. Se DESHACE en vez de impedir: para saber que es un lector hacen falta varias teclas, y para entonces las primeras ya aterrizaron |
| La velocidad se mide con el reloj del EVENTO y en PROMEDIO | Dos correcciones del mismo día. `Date.now()` se lee cuando el manejador alcanza a correr, y entre tecla y tecla React repinta la tabla: ese repintado se sumaba y un lector parecía una persona. `timeStamp` lo estampa el navegador cuando nace la tecla. Y se mide el promedio de la ráfaga entera, no cada par: UN hipo partía la ráfaga en dos y el búfer llegaba al Enter con una sola tecla dentro |
| **En celular la línea se apila**, no hay tabla que desplazar | Con cuatro columnas en 390 px la tabla se corre de lado, y como el foco salta al precio tras cada escaneo, la vista se iba al precio y el nombre desaparecía. Son dos renders DISTINTOS y no el mismo escondido con CSS: los dos a la vez duplicarían los `id` de cada campo |
| La cámara solo se ofrece con el **dedo** como puntero | `(pointer: coarse)`, no el ancho de la ventana: una laptop con la ventana angosta sigue siendo una laptop, y su cámara apunta a la cara. **La regla vive dentro de `BarcodeScanner`** desde que el mostrador la pidió igual (Carlos, 2026-09-17): las dos pantallas que lo usan la quieren idéntica, y la tercera que venga también |
| Descartar y dar de alta **preguntan**, y el aviso se enfoca solo | Descartar pierde media hora de escaneo. Dar de alta no borra nada, pero deshacer 60 productos es borrarlos de a uno: en la práctica no hay vuelta atrás, y el diálogo se gana el lugar diciendo cuántos crea y a cuántos les cambia el precio |
| Los faltantes se marcan recién al intentar dar de alta | Una línea recién escaneada no está mal; pintar rojo mientras se escanea entrena a ignorarlo |

**Estados de línea:** buscando · nombre sugerido (del catálogo global, editable) · **nombre en {idioma}** · **ya lo tienes** (nombre de solo lectura **y con fondo gris para que se vea que lo es**, solo el precio se edita, y al guardar **solo se actualiza el precio**) · **escribe el nombre** · no se pudo consultar.

> **La insignia dice qué hacer, no de dónde sale el dato (Carlos, 2026-09-17).** Se llamaba «Nuevo para todos», que contaba que el nombre tecleado alimenta el catálogo compartido. Para quien está cargando su catálogo eso no le sirve de nada — lo único que necesita saber es que ese nombre lo escribe él. El aporte al catálogo global sigue ocurriendo; lo que se quitó es contarlo en cada renglón.

> **El idioma del nombre (F10-LANG, 2026-09-16).** El catálogo global guarda el nombre en español y en inglés cuando Open Food Facts los tiene, y la consulta elige en tres escalones: **tu idioma, el otro que hablamos, y el original en el que venga**. El segundo escalón importa: un aceite con «Extra Virgin Olive Oil» guardado seguía sugiriendo el francés a un usuario en español porque el respaldo saltaba directo al original. Cuando solo existe en otro idioma —pasa con dos de cada tres productos canadienses, que solo están en francés— **se sugiere igual, y la insignia lo dice**: «Nombre en francés» en vez de «Nombre sugerido». Con la marca al lado alcanza para reconocer el producto que se tiene en la mano; lo que no se hace es disfrazarlo de sugerencia como cualquier otra. En cuanto la persona reescribe el nombre, el aviso desaparece: lo que hay ahora lo escribió ella, en el suyo — **y ese nombre llena la casilla vacía del catálogo compartido**, así que el siguiente negocio en ese idioma ya lo encuentra bien.

**El borrador vive en el navegador** (`sellpoint.quickCatalog`), sobrevive a salir de la pantalla y a recargar, y está sellado con `tenantId:userId`: un mostrador con dos cuentas no da de alta el catálogo del vecino. Tope de 100 líneas, el mismo del API.

**Las tres líneas de ayuda, arriba de todo.** Tres y no un manual: quien llega quiere escanear, no leer. Cada una contesta una pregunta que la pantalla provocaba.

| Dice | Porque |
|---|---|
| Para productos con código de barras **del fabricante** | Los que solo tienen un código interno del negocio entran por la plantilla de Excel o por «Nuevo producto». Esta pantalla solo acepta dígitos de 6 a 14 y no explicarlo dejaba a la persona chocando con el rechazo |
| **Puedes volver cuando quieras** | Un cliente nuevo no sabe si esto es de una sola vez. Se dice además qué pasa con lo que ya tiene: solo se le actualiza el precio |
| El nombre es el que verás **en tu catálogo y en el ticket** | Se dice la regla con palabras —marca, producto y presentación— y el ejemplo la ilustra: «Agua natural 1 L» y «Agua natural 600 ml» son dos productos distintos. El campo del nombre lo repite en su texto de ayuda («Ej.: Agua natural 1 L»). **El ejemplo es genérico a propósito** (Carlos, 2026-09-17): antes decía «Cheetos», que es marca registrada de un tercero dentro de nuestra interfaz, y además es botana — una farmacia o una ferretería veían el ejemplo del negocio de otro |

**Qué NO pide esta pantalla:** existencias (entran por una Entrada, que es donde el sistema pide almacén, lote y caducidad), costo (se descubre al recibir mercancía; inventarlo envenena los márgenes), unidad e impuesto (piezas y el default del negocio).

---

### 6.6 Servicios — Lista y alta

**Ruta:** `/catalog/services` · **Permiso:** `services:read`

> **Nuevo en F3-SVC (2026-08-19):** el catálogo de lo que el negocio **vende pero no almacena** — un corte de pelo, una reparación, una consulta. Tabla propia y no un producto con bandera: un servicio no tiene unidad base, ni lotes, ni stock, ni presentaciones, y nunca aparece en Entradas, Salidas, Conteos ni Kardex. El POS de F4 lo cobra igual que a un producto.
>
> **Extendido en F3-SVC-06..09 (servicios por almacén):** esta pantalla es el **catálogo MAESTRO**, y cada servicio declara **en qué almacenes se ofrece**. Semántica explícita: **sin almacenes marcados, el servicio no se vende en ninguno** (al revés que el alcance de usuarios, donde vacío = todos). El alta nace con todos marcados —desmarcar es restringir— y el POS de F4 solo ofrece los asociados al almacén del turno. **Consecuencia a tener presente: un almacén nuevo nace sin servicios** hasta que alguien los asocie desde acá.

```
┌────────────────────────────────────────────────────────────────┐
│  Catálogo › Servicios                     [➕ Nuevo servicio]   │
│                                                                │
│  Buscar servicio                                               │
│  ┌──────────────────────────┐                                  │
│  │ Código o nombre…         │                                  │
│  └──────────────────────────┘                                  │
│                                                                │
│  │ Código │ Nombre          │ Costo │ Precio │Almacén│ Estado│       │
│  ├────────┼─────────────────┼───────┼────────┼────────┼───────┤│
│  │ CORTE  │ Corte de cabello│  40   │  150   │ 2 de 2│ Activo│ ⋮   ││
│  │ TINTE  │ Tinte completo  │ 120   │  450   │ 1 de 2│ Activo│ ⋮   ││
│  │ MANI   │ Manicura        │  30   │  120   │ 0 de 2│Inactivo│ ⋮  ││
└────────────────────────────────────────────────────────────────┘
```

**Form (alta y edición, en línea sobre la tabla):**

```
┌──────────────────────────────────────────────┐
│  Nuevo servicio                              │
│                                              │
│  Código *              Nombre *              │
│  ┌──────────────┐      ┌──────────────────┐  │
│  │ CORTE        │      │ Corte de cabello │  │
│  └──────────────┘      └──────────────────┘  │
│  El nombre corto con el                      │
│  que lo buscas al cobrar.                    │
│                                              │
│  Descripción                                 │
│  ┌────────────────────────────────────────┐  │
│  └────────────────────────────────────────┘  │
│                                              │
│  Costo                 Precio                │
│  ┌──────────────┐      ┌──────────────────┐  │
│  │ 40.00        │      │ 150.00           │  │
│  └──────────────┘      └──────────────────┘  │
│                        Lo que cobras por     │
│                        este servicio.        │
│                                              │
│  Almacenes donde se ofrece                   │
│                        [Deseleccionar todos] │
│  Marca dónde se puede vender este servicio.  │
│    ☑ Almacén Central                         │
│    ☑ Sucursal Norte                          │
│                                              │
│             [Guardar]  [Cancelar]            │
└──────────────────────────────────────────────┘
```

Con **cero almacenes marcados** el form avisa: «Sin almacenes marcados, este servicio NO se podrá vender en ninguno». Es un estado **válido** —un servicio en preparación— pero nunca silencioso.

**Acciones disponibles por rol**

| Acción | TenantAdmin | Manager | POS_Seller | Viewer |
|---|---|---|---|---|
| Ver el catálogo | ✅ | ✅ | ✅ (para vender) | ✅ |
| Crear / editar | ✅ | ✅ | ❌ | ❌ |
| Desactivar | ✅ | ✅ | ❌ | ❌ |
| Eliminar | ✅ | ✅ | ❌ | ❌ |

**Desactivar vs eliminar:** desactivar lo esconde del POS y se deshace con un clic — **no pide confirmación**. Eliminar lo borra sin vuelta atrás y **sí** la pide, con el diálogo nombrando la alternativa. Cuando F4 traiga ventas, un servicio ya vendido dejará de poder eliminarse (409) y desactivar será la única salida.

---

## 7. Almacenes

**Ruta:** `/warehouses` · **Permiso:** `warehouses:read`

```
┌────────────────────────────────────────────────────────────────┐
│  Almacenes                                                     │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│  🔍 (Buscar...)                          [➕ Nuevo almacén]   │
│                                                                │
│  ┌──────────────────────────────────────────────────────────┐ │
│  │ Nombre        │ Ubicación         │ Productos │ Estado ⋮ │ │
│  ├──────────────────────────────────────────────────────────┤ │
│  │ Central       │ CDMX · Roma Norte │   1,250   │  ●  ⋮   │ │
│  │ Sucursal Sur  │ CDMX · Coyoacán   │     830   │  ●  ⋮   │ │
│  │ Bodega Norte  │ EdoMex · Tlalnepantla │ 2,100 │  ●  ⋮   │ │
│  └──────────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────┘
```

**Form de creación/edición:**

> **Actualizado en F1-ADDR (2026-09-08):** la dirección dejó de ser texto libre. Es
> **estructurada y universal** (calle y número, línea 2, ciudad, región, código
> postal) y el formulario pinta los campos que el PAÍS del negocio usa, en su orden
> y con su vocabulario —«Colonia» y «Estado» en México, «Apt, suite or unit» y
> «Province or territory» en Canadá— desde `packages/shared/src/address.ts`
> (MERCADOS.md §4). Sigue siendo opcional en el almacén; el código postal, si viene,
> se valida contra la regla del país. La versión de 2026-08-16 la había dejado en
> texto libre porque el desglose colonia/alcaldía/estado del mockup original era
> México-céntrico: la respuesta correcta no era quitar el desglose, era hacerlo por
> país. Los **racks quedaron FUERA de F2**: no existen en ningún modelo de datos y
> se decidirán cuando llegue el stock por ubicación.

```
┌────────────────────────────────────────────────────────────────┐
│  Nuevo almacén                                                 │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│   Nombre del almacén *                                         │
│   (_________________________________________________)          │
│                                                                │
│   Calle y número                                               │
│   (_________________________________________________)          │
│   Colonia                          (según el país)             │
│   (_________________________________________________)          │
│   Código postal          Ciudad o municipio                    │
│   (______________)       (___________________________)         │
│   Estado                                                       │
│   [ Elige uno                                          ▾ ]     │
│                                                                │
│                            [Cancelar]  [Guardar almacén]       │
└────────────────────────────────────────────────────────────────┘
```

**Acciones (TenantAdmin/Manager):** crear, editar, desactivar. Desactivar pide confirmación; la validación "no desactivar con stock" llega con F3 (hoy no hay movimientos).

---

## 8. Movimientos

> **Evolución (atomización F3, 2026-08-17).** Los mockups de esta sección quedan alineados con el tablero de F3: **sin campo `Fecha`** en entradas y salidas (no hay backdating — `created_at` es el momento real, el kardex es cronología real); **sin `Producción interna`** (los compuestos nunca tienen stock persistido); "Merma / Daño" va bajo `adjustment` (o `loss` si es pérdida) — el enum no tiene `waste`; el motivo `transfer` **no aparece en el form de entrada** (la recepción se hace desde "Traspasos en tránsito"); en Inventario físico **no hay checkbox de bloqueo** y la plantilla es **una sola**: `sku, nombre, unidad, lote, caducidad, ubicación, teórico, contado` — los productos que controlan lotes (`tracks_lots`) ocupan una fila por (lote, ubicación), los demás una fila con esas columnas vacías (F3-LOTS, mismo día: lote/caducidad/ubicación son dimensiones genéricas del stock, opt-in por producto; la salida y el POS aplican **FEFO**); **aprobar** el conteo y **cancelar** un traspaso exigen `inventory:manage` (solo TenantAdmin). El detalle de producto gana dos tabs: **Kardex** y **Stock por almacén** (con total, bajo mínimo y en tránsito).
>
> **Evolución (documentos con borrador, 2026-08-18).** Cada serie tiene ahora **su propio menú y su propio listado** — Entradas, Salidas, Inventario — con buscador por folio, filtro de estatus y botón de crear (§ 8.6, un mismo componente montado tres veces). Ese botón **crea el borrador con su folio** y abre la pantalla del documento (§ 8.7), que es una sola: en `draft` es captura con **autoguardado** y panel de previa en vivo (stock actual → resultante), y en `confirmed` es solo lectura. Un movimiento a medio cargar **se retoma buscando su folio**, incluso desde otra máquina u otro usuario. **Tres series y nada más**: `ENT`, `SAL`, `INV` — un traspaso es una `SAL` con motivo Traspaso y su recepción una `ENT` con el mismo motivo, porque el motivo no cambia el tipo de papel.

### 8.1 Entradas

**Rutas:** `/movements/entries` (listado con buscador por folio + botón «Nueva entrada») → `/movements/documents/$documentId` (captura) · **Permiso:** `inventory:movement`

> Una sola pantalla cubre todos los casos de entrada. El campo **Motivo** dispara campos contextuales adicionales.
>
> La captura vive en la pantalla del documento, que es común a Entradas, Salidas e Inventario Físico: el borrador nace con folio, así que se puede cerrar el sistema a mitad de la carga y retomarlo buscándolo por folio.

```
┌────────────────────────────────────────────────────────────────┐
│  Movimientos > Nueva Entrada                           │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│  ─── Cabecera ─────────────────────────────────────            │
│                                                                │
│   Almacén destino *                                            │
│   ▼ Central                                                    │
│                                                                │
│   Motivo *                                                     │
│   ▼ Factura/Compra                                             │
│     ──────────────                                             │
│     Factura/Compra                                             │
│     Ajuste                                                     │
│     Traspaso (desde otro almacén)                              │
│     Devolución de cliente                                      │
│                                                                │
│                                                                │
│  ─── Campos según motivo ─────────────────────                │
│  {motivo = Factura}                                            │
│   Referencia (nº de documento) *                               │
│   (FAC-001-2026)                                               │
│   Costo unitario por línea (columna adicional en la tabla)     │
│   ℹ️ Sin catálogo de proveedores: si lo necesitás, armalo como  │
│      subcatálogo. El nº de documento va en Referencia.          │
│                                                                │
│  {motivo = Traspaso}  ← no está en este form: la recepción     │
│   se confirma desde "Traspasos en tránsito" (§ 8.3), que       │
│   manda el transfer_id. Una entrada 'transfer' sin traspaso    │
│   se rechaza; para corregir un traspaso mal hecho, usá Ajuste. │
│                                                                │
│  {motivo = Ajuste / Devolución}                                │
│   Nota *                  Autoriza (opcional)                  │
│   (_______________________)  ▼ Juan Pérez                     │
│                                                                │
│  ─── Productos ───────────────────────────────────             │
│                                                                │
│   📷 [Escanear código]  o  🔍 (Buscar producto...)            │
│                                                                │
│   ┌──────────────────────────────────────────────────────┐    │
│   │ SKU     │ Producto         │ Cant. │ {Costo}* │ Tot.│    │
│   ├──────────────────────────────────────────────────────┤    │
│   │ PAR-500 │ Paracetamol 500mg│  50   │  $10.00  │ $500│ 🗑 │
│   │ IBU-400 │ Ibuprofeno 400mg │  30   │  $15.00  │ $450│ 🗑 │
│   └──────────────────────────────────────────────────────┘    │
│   * Columna Costo solo visible si motivo=Factura               │
│                                                                │
│                                       Total: $950.00           │
│                                                                │
│   💾 Guardado · ENT-000042 · Borrador                          │
│                          [Anular]        [Confirmar entrada]   │
└────────────────────────────────────────────────────────────────┘
```

**Carga por Excel (alternativa a cargar producto por producto):**

```
│  ─── Cargar desde archivo ─────────────────────────            │
│   📥 [Descargar plantilla .xlsx] [.csv]                        │
│      (columnas: sku, presentacion, cantidad,                   │
│       costo_unitario, lote, caducidad, ubicacion)              │
│   📎 [ Elegir archivo ]  entrada-agosto.xlsx                   │
```

**Panel de previa (siempre visible, se actualiza al editar):**

```
┌────────────────────────────────────────────────────────────────┐
│  Previa — ENT-000042 · Borrador · Almacén Central              │
│  Motivo: Factura de compra · Ref: F-88213                      │
├────────────────────────────────────────────────────────────────┤
│  12 líneas · 12 productos · 1 lote nuevo · 1 error             │
│                                                                │
│  # SKU      Producto      Present.  Cant.   Stock              │
│  1 PAR-500  Paracetamol   Caja x12  3 = 36   10 → 46           │
│  2 IBU-400  Ibuprofeno    Unidad        50    0 → 50  🆕 lote  │
│  3 XXX-999  —                          10     —                │
│    ⚠ Fila 3: no existe un producto con ese código             │
│                                                                │
│                            [Confirmar entrada]                 │
│                             (bloqueado: hay 1 error)           │
└────────────────────────────────────────────────────────────────┘
```

**Al confirmar,** la misma pantalla pasa a solo lectura:

```
│  ENT-000042 · Confirmado · 18/08/2026 19:42                    │
│     [ Descargar PDF ]              [ Volver a Entradas ]       │
```

**Acciones:**
- Cambiar el motivo dispara reactividad en la UI (muestra/oculta campos contextuales)
- Escanear con cámara o buscar manualmente (predictivo por SKU/nombre/barcode)
- Descargar la plantilla y subir un archivo (reemplaza o suma líneas a la tabla)
- Editar cantidad (y costo unitario si motivo=Factura) en cada línea
- Eliminar línea
- Todo se **guarda solo** con debounce; el indicador dice "Guardado". Se puede cerrar el sistema y volver por el folio (§ 8.6)
- **Confirmar** dispara la transacción atómica; el folio ya lo tenía desde que nació el borrador
- **Anular** deja el documento `canceled` con su folio (la serie no pierde números)

**Casos de uso relacionados:** [CU-MOV-01](CASOS_DE_USO.md#cu-mov-01--registrar-una-entrada).

**Selector de presentación al agregar línea:** cuando el usuario escanea o busca un producto, si tiene varias **presentaciones comprables**, aparece un selector inline (ej: "Caja 1L" / "Caja 2L" / "Granel"). El sistema convierte automáticamente la cantidad ingresada a la `base_unit` del producto al persistir el movimiento.

---

### 8.2 Salidas

**Rutas:** `/movements/exits` (listado con buscador por folio + botón «Nueva salida») → `/movements/documents/$documentId` (captura) · **Permiso:** `inventory:movement`

> Una sola pantalla cubre todos los casos de salida. El campo **Motivo** dispara campos contextuales y validaciones. Entre ellos, **Traspaso**: ver § 8.3.

```
┌────────────────────────────────────────────────────────────────┐
│  Movimientos > Nueva Salida                            │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│   Almacén origen *                                             │
│   ▼ Central                                                    │
│                                                                │
│   Motivo *                                                     │
│   ▼ Ajuste                                                     │
│     ──────────────                                             │
│     Ajuste / Merma / Daño                                      │
│     Traspaso (a otro almacén)                                  │
│                                                                │
│     Pérdida / Robo                                             │
│     Consumo interno                                            │
│     Caducado                                                   │
│                                                                │
│  ─── Campos según motivo ─────────────────────                │
│  {motivo = Traspaso}                                           │
│   Almacén destino *                                            │
│   ▼ Sucursal Sur                                               │
│   ℹ️ Al confirmar, el stock queda EN TRÁNSITO hasta que        │
│      Sucursal Sur confirme la recepción. Mirá el estado en     │
│      la vista 'Traspasos en tránsito'.                         │
│                                                                │
│  {motivo = Ajuste / Merma / Pérdida / Caducado}               │
│   Autoriza *              Nota *                               │
│   ▼ Juan Pérez            (_____________________________)     │
│                                                                │
│  {motivo = Consumo interno}                                    │
│   Área / Concepto *                                            │
│   (Limpieza, EPP, evento, etc.)                                │
│                                                                │
│  ─── Productos ──                                              │
│   📷 [Escanear]  🔍 (Buscar...)                                │
│   ┌──────────────────────────────────────────────────────┐    │
│   │ SKU     │ Producto         │ Disponible │ Cantidad  │    │
│   ├──────────────────────────────────────────────────────┤    │
│   │ PAR-500 │ Paracetamol 500mg│    120     │   (50)    │ 🗑 │
│   │ IBU-400 │ Ibuprofeno 400mg │     30     │   (15)    │ 🗑 │
│   └──────────────────────────────────────────────────────┘    │
│   ⚠ Validación en vivo: bloquea cantidad > stock disponible   │
│                                                                │
│   💾 Guardado · SAL-000019 · Borrador                          │
│                          [Anular]        [Confirmar salida]    │
└────────────────────────────────────────────────────────────────┘
```

**Acciones:**
- Cambiar motivo dispara campos contextuales
- Validación en vivo de stock disponible (no permite confirmar si excede)
- Descargar plantilla (`sku, presentacion, cantidad, lote, ubicacion` — sin costo: una salida no tiene precio de compra) y subir un Excel
- El panel de previa suma el **Disponible** por línea y, en productos con lote, **de qué lote saldría por FEFO** ("saldrá 1 del lote st10, vence 01/07/2026")
- El folio es `SAL-000019` **también cuando el motivo es Traspaso**: un traspaso no tiene serie propia, y la nota de envío es el PDF de esa salida

**Casos de uso relacionados:** [CU-MOV-02](CASOS_DE_USO.md#cu-mov-02--registrar-una-salida).

**Selector de presentación y productos compuestos:** análogo a Entrada. Si el motivo es `consumption` o `expired` y el producto es compuesto, se descuentan los componentes en transacción atómica (no el compuesto en sí).

---

### 8.3 Traspasos en Tránsito

**Ruta:** `/movements/transfers` · **Permiso:** `inventory:read` (ver) · `inventory:movement` (confirmar recepción)

> Stock que está fuera del almacén origen pero todavía no fue confirmado en el destino. Visibilidad crítica para detectar pérdidas o demoras.

**El traspaso no tiene pantalla de captura propia ni serie de folios propia.** Es un par de documentos que ya existen:

| Etapa | Qué es | Dónde se captura | Folio |
|---|---|---|---|
| Despacho | **Salida** con motivo `transfer` + almacén destino | § 8.2 Salidas | `SAL-…` |
| Recepción | **Entrada** con motivo `transfer`, líneas precargadas con lo enviado | § 8.1 Entradas | `ENT-…` |

Al confirmar la salida, el stock baja en el origen y queda **en tránsito**: no suma en el destino hasta que alguien confirma la entrada. Esta pantalla no captura nada — muestra el **estado del viaje** (qué salió y todavía no llegó, y hace cuánto), que es lo único que no se ve desde Entradas ni Salidas.

```
┌────────────────────────────────────────────────────────────────┐
│  Movimientos > Traspasos en Tránsito                           │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│  ┌──────────────────────┐ ┌────────────────────────────┐       │
│  │ Pendientes de recibir│ │ Pendientes de enviar (mis) │       │
│  │        (3)           │ │           (1)              │       │
│  └──────────────────────┘ └────────────────────────────┘       │
│                                                                │
│   Filtros: Fecha 📅 | Origen ▼ | Destino ▼ | Antigüedad ▼     │
│                                                                │
│  ┌────────────────────────────────────────────────────────┐   │
│  │ Folio   │ Fecha   │ Origen   │ Destino │ Líneas │ Días │   │
│  ├────────────────────────────────────────────────────────┤   │
│  │ SAL-127 │ 17/05   │ Norte    │ Central │   8    │  0   │   │
│  │ SAL-124 │ 16/05   │ Norte    │ Central │   3    │  1   │   │
│  │ SAL-118 │ 09/05   │ Sur      │ Central │  12    │ 🟠 8 │   │
│  └────────────────────────────────────────────────────────┘   │
│                                                                │
│   🟠 = más de 7 días en tránsito (revisar si llegó)           │
│                                                                │
│   {Click en una fila → confirmar que vas a recibirlo}          │
└────────────────────────────────────────────────────────────────┘
```

**Confirmación de intención** (al hacer click en un traspaso pendiente de recibir):

```
┌────────────────────────────────────────────────────────┐
│  Recibir el traspaso SAL-000124                        │
├────────────────────────────────────────────────────────┤
│                                                        │
│   Bodega Norte → Central  ·  3 líneas                  │
│   Enviado: 16/05/2026  ·  Autorizó: María López        │
│                                                        │
│   Se va a crear una Entrada en borrador con las        │
│   cantidades enviadas ya cargadas. Ahí ajustas lo      │
│   que realmente llegó y la confirmas.                  │
│                                                        │
│                     [Cancelar]  [Crear entrada]        │
└────────────────────────────────────────────────────────┘
```

Este diálogo **no captura cantidades**: `POST /transfers/:id/receipt-draft` crea el borrador `ENT-…` y navega a `/movements/documents/$id`. El conteo real ocurre ahí, en la misma pantalla de documento que cualquier entrada — con las mismas columnas, las mismas validaciones y, sobre todo, con folio: si el sistema se cierra a mitad de la descarga del camión, la recepción se retoma buscando ese folio. Un modal no sobrevive a un F5.

En la pantalla del documento, la cara de recepción agrega la columna **Enviado** junto a la cantidad, y:

- **Recibido < enviado** → nota explicativa obligatoria; la diferencia queda como merma del traspaso.
- **Recibido > enviado** → bloqueado. Si llegó excedente, se registra como Entrada aparte con motivo Ajuste.

**Acciones (TenantAdmin/Manager del almacén destino):**
- Confirmar sin diferencias
- Confirmar con diferencia menor (cantidad recibida < enviada) → nota obligatoria
- Cancelar traspaso (caso edge: nunca llegó por robo total) → solo TenantAdmin, requiere justificación

**Casos de uso relacionados:** [CU-MOV-03](CASOS_DE_USO.md#cu-mov-03--confirmar-recepción-de-traspaso), [CU-MOV-04](CASOS_DE_USO.md#cu-mov-04--ver-traspasos-en-tránsito).

---

### 8.4 Inventario Físico

**Rutas:** `/movements/counts` (listado con buscador por folio + botón «Nuevo conteo») → `/movements/documents/$documentId` (captura) · **Permiso:** `inventory:movement`

**Paso 1 — Iniciar conteo:**

```
┌────────────────────────────────────────────────────────────────┐
│  Inventario Físico                                             │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│   Almacén a inventariar *                                      │
│   ▼ Central                                                    │
│                                                                │
│   ℹ️ El conteo se aplica sobre el saldo del momento de aprobar │
│                                                                │
│   📥 [Descargar plantilla .xlsx] [.csv]                       │
│      (columnas: sku, nombre, unidad, lote, caducidad,          │
│       ubicación, teórico, contado — lote/cad./ubic. vacíos     │
│       en productos que no controlan lotes)                     │
│                                                                │
│   ─── Sube tu Excel completado ──                              │
│   ┌──────────────────────────────────────┐                    │
│   │   📁 Arrastra o selecciona archivo   │                    │
│   └──────────────────────────────────────┘                    │
│                                                                │
│                                  [Procesar inventario]         │
└────────────────────────────────────────────────────────────────┘
```

**Paso 2 — Reporte de discrepancias:**

```
┌────────────────────────────────────────────────────────────────┐
│  Reconciliación — Almacén Central                              │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│  Resumen:                                                      │
│    Productos contados: 1,247                                   │
│    Coincidencias exactas: 1,180                                │
│    Discrepancias: 67                                           │
│                                                                │
│  ┌──────────────────────────────────────────────────────────┐ │
│  │ SKU     │ Teórico │ Contado │ Diferencia │ Ajuste neto │ │
│  ├──────────────────────────────────────────────────────────┤ │
│  │ PAR-500 │   120   │   115   │     -5     │   -5 unid.  │ │
│  │ IBU-400 │     5   │    12   │     +7     │   +7 unid.  │ │
│  │ AMX-500 │    80   │    78   │     -2     │   -2 unid.  │ │
│  │ ...                                                      │ │
│  └──────────────────────────────────────────────────────────┘ │
│                                                                │
│  ⚠ Al aprobar, el sistema generará:                           │
│    • Salida total del stock teórico                            │
│    • Entrada total del stock contado                           │
│    • Todas las diferencias quedarán en el audit log            │
│                                                                │
│             [Cancelar]    [Descargar reporte]    [Aprobar]     │
└────────────────────────────────────────────────────────────────┘
```

---

### 8.5 Histórico de Movimientos / Kardex

**Ruta:** tab **Kardex** dentro de `/catalog/products` (detalle de producto) — `GET /products/:id/kardex` · **Permiso:** `inventory:read` · *(`/movements/history` como vista global no está en F3; el kardex es una vista del producto)*

```
┌────────────────────────────────────────────────────────────────┐
│  Kardex — Paracetamol 500mg (SKU: PAR-500)                     │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│   Almacén: ▼ Todos     Rango: 📅 01/04 — 17/05/2026           │
│   Tipo movimiento: ▼ Todos                                     │
│                                                                │
│  ┌──────────────────────────────────────────────────────────┐ │
│  │ Fecha     │ Tipo          │ Cant │ Stock final │ Usuario │ │
│  ├──────────────────────────────────────────────────────────┤ │
│  │ 17/05 14:30│ Entrada factura│ +50 │     120     │ Juan   │ │
│  │ 17/05 13:15│ Venta #4521    │  -2 │      70     │ María  │ │
│  │ 17/05 11:00│ Salida ajuste  │ -10 │      72     │ Juan   │ │
│  │ 16/05 18:45│ Venta #4498    │  -5 │      82     │ Pedro  │ │
│  │ ...                                                      │ │
│  └──────────────────────────────────────────────────────────┘ │
│                                                                │
│  [📤 Exportar Excel]                                          │
└────────────────────────────────────────────────────────────────┘
```

---

### 8.6 Listados por serie (Entradas · Salidas · Inventario)

**Rutas:** `/movements/entries` · `/movements/exits` · `/movements/counts` — **el mismo componente montado tres veces**, parametrizado por tipo · **Permiso:** `inventory:read` (crear exige `inventory:movement`)

> Es la puerta de entrada de cada serie: acá se busca por folio, se ve el estatus y se crea. **El botón de crear es el que genera el folio y el borrador.**

```
┌────────────────────────────────────────────────────────────────┐
│  Movimientos > Entradas                    [ + Crear entrada ] │
├────────────────────────────────────────────────────────────────┤
│  🔍 [ folio…            ]                                      │
│  ( Borradores )( Confirmados )( Anulados )                     │
│  [Almacén ▾] [Desde][Hasta] [Usuario ▾]                        │
├────────────────────────────────────────────────────────────────┤
│  Folio       Estado      Almacén   Motivo      Líneas  Quién   │
│  ENT-000043  ● Borrador  Central   Traspaso      8     J. Paz  │
│  ENT-000042  ✓ Confirmado Central  Factura      12     A. Ruiz │
│  ENT-000041  ✓ Confirmado Sucursal Devolución    2     C. Díaz │
│                                              ‹ 1 2 3 ›         │
└────────────────────────────────────────────────────────────────┘
```

- Por defecto **no lista los anulados**; entran con su chip.
- Un **borrador** se abre y se sigue cargando donde quedó ([CU-MOV-08](CASOS_DE_USO.md#cu-mov-08--retomar-un-movimiento-a-medio-cargar)).
- Sin `inventory:movement` el listado se ve pero el botón de crear no existe.
- En **Salidas**, los traspasos aparecen como cualquier salida, con motivo «Traspaso» y su destino.

---

### 8.7 Documento (captura y detalle)

**Ruta:** `/movements/documents/$documentId` · **Permiso:** `inventory:read` (editar y confirmar, `inventory:movement`; confirmar un conteo, `inventory:manage`)

> **Una sola pantalla con dos caras.** En `draft` es el formulario de captura con autoguardado y previa en vivo (los mockups de § 8.1 y § 8.2). En `confirmed` o `canceled` es solo lectura de lo que realmente pasó.

**Cabecera del confirmado:**

```
┌────────────────────────────────────────────────────────────────┐
│  ENT-000042   ✓ Confirmado          [ Descargar PDF ]          │
│  Entrada · Almacén Central · 18/08/2026 19:42          │
│  Motivo: Factura de compra · Ref: F-88213 · Registró: A. Ruiz  │
├────────────────────────────────────────────────────────────────┤
│  #  SKU      Producto      Present.   Cantidad   Costo         │
│  1  PAR-500  Paracetamol   Caja x12   3 = 36 u   $15.50        │
│  2  IBU-400  Ibuprofeno    Unidad         50 u   $ 9.00        │
└────────────────────────────────────────────────────────────────┘
```

En un documento confirmado las líneas muestran **lo que el ledger asentó**: si FEFO partió una línea en dos lotes, se ven los dos.

**El PDF:**

```
┌──────────────────────────────────────────────┐
│ DISTRIBUIDORA DEL NORTE S.A. DE C.V.         │
│ RFC: DNO010203AB4        ENTRADA     │
│                          Folio: ENT-000042   │
├──────────────────────────────────────────────┤
│ Almacén: Central      Fecha: 18/08/2026 19:42│
│ Motivo: Factura de compra   Ref: F-88213     │
│ Registró: Ana Ruiz                           │
├──────────────────────────────────────────────┤
│ #  SKU      Producto        Present.   Cant. │
│ 1  PAR-500  Paracetamol   Caja x12    3 = 36 │
│ 2  IBU-400  Ibuprofeno     Unidad         50 │
├──────────────────────────────────────────────┤
│ Total de líneas: 2                           │
│                                              │
│ ____________  ____________  ____________     │
│   Entregó       Recibió       Autorizó       │
└──────────────────────────────────────────────┘
```

**Notas de diseño:**
- El PDF de un **borrador** sale con marca de agua «BORRADOR» y el de un anulado, «ANULADO». Un papel sin marca es un papel que alguien va a firmar.
- **No hay un "total de unidades"**: sumar 36 unidades + 2.5 kg + 400 ml da un número que no significa nada. El pie cuenta **líneas**; la cantidad va por línea con su unidad.
- El cuerpo cambia por tipo: un inventario físico muestra **teórico / contado / diferencia** en vez de presentación y costo.
- Se renderiza en el servidor y se baja con el token en la cabecera (un `<a href>` plano daría 401), con el folio como nombre de archivo.
- Un documento de cientos de líneas sale paginado con el encabezado de la tabla repetido.

**Casos de uso relacionados:** [CU-MOV-07](CASOS_DE_USO.md#cu-mov-07--buscar-un-documento-y-reimprimir-su-pdf), [CU-MOV-08](CASOS_DE_USO.md#cu-mov-08--retomar-un-movimiento-a-medio-cargar).

---

## 9. Punto de Venta (POS)

### 9.1 Pantalla principal de venta

**Ruta:** `/pos` · **Permiso:** `pos:sell` · **PWA optimizada para tablet**

```
┌─────────────────────────────────────────────────────────────────┐
│  🛒 POS — {Almacén Centro} · Turno abierto desde 09:00  {María L. ▼} │
├──────────────────────────────────────────┬──────────────────────┤
│                                          │                      │
│  📷 [   Escanear con cámara    ]         │      CARRITO         │
│                                          │                      │
│  🔍 (Buscar producto...)                 │  ┌────────────────┐  │
│                                          │  │ Paracetamol    │  │
│  ─── Acceso rápido ───                  │  │ 1 × $15.00     │  │
│                                          │  │           🗑   │  │
│  ┌─────┐ ┌─────┐ ┌─────┐ ┌─────┐        │  │ [- 1 +]        │  │
│  │ 💊  │ │ 💊  │ │ 💊  │ │ 💊  │        │  ├────────────────┤  │
│  │PAR  │ │IBU  │ │AMX  │ │OME  │        │  │ Ibuprofeno     │  │
│  │$15  │ │$22  │ │$45  │ │$30  │        │  │ 2 × $22.50     │  │
│  └─────┘ └─────┘ └─────┘ └─────┘        │  │ [- 2 +]    🗑  │  │
│                                          │  └────────────────┘  │
│  ┌─────┐ ┌─────┐ ┌─────┐ ┌─────┐        │                      │
│  │ 💊  │ │ 💊  │ │ 💊  │ │ 💊  │        │  Subtotal:   $60.00 │
│  │...  │ │...  │ │...  │ │...  │        │  Descuento:   -$0.00 │
│  └─────┘ └─────┘ └─────┘ └─────┘        │  ─────────────────  │
│                                          │  TOTAL:      $60.00  │
│                                          │                      │
│                                          │  [🗑 Vaciar]         │
│                                          │  [💳 COBRAR]        │
│                                          │                      │
└──────────────────────────────────────────┴──────────────────────┘
```

> **Actualizado pre-F4 (2026-08-21):** la barra muestra el **almacén del turno** (deuda
> de F3-HOME-05: el vendedor tiene que saber desde dónde está descontando), y el input
> principal es **extensible** (strategy de lookups, ARQUITECTURA § 9.4): acepta SKU,
> código de barras, texto, **servicios** ofrecidos en ese almacén y **folio `COT-…`**
> (carga una cotización — ver § 9.5 y CU-POS-05).

> **El folio en la dirección (F9-RESTO-26, 2026-11-28):** `/pos?folio=COT-000123` abre la
> confirmación de esa cotización igual que si se hubiera tecleado (`validateSearch` solo deja
> pasar un texto no vacío de hasta 64 caracteres). Es del núcleo: el botón «Cobrar» de un
> módulo arma la dirección con `posFolioLink(folio)` (`lib/pos/folio-link.ts`) y lo muestra
> solo con `pos:sell`. Sin turno, «Abrir turno» dice qué cotización espera y la abre al
> abrirlo. Al cerrar la confirmación, el folio sale de la dirección (recargar no la reabre).

> **Cobro directo (2026-11-28):** `posFolioLink(folio, { charge, back, backLabel })` arma
> `/pos?folio=COT-…&charge=true&back=/ruta/interna&backLabel=Mesa 2`. `validateSearch` acepta
> `charge` como sí (`true`/`1`), `back` solo como ruta INTERNA (empieza con `/`, no con `//`, sin
> `://`, `\` ni caracteres de control, hasta 200) y `backLabel` recortado de 1 a 40; lo demás
> llega como `undefined`. Con `charge`, la caja vuelca la cotización sola (`loadQuoteIntoCart`,
> `lib/pos/load-quote.ts`, la misma de «Cargar al carrito») y abre el cobro, solo si el carrito
> está vacío y cada renglón se vende y alcanza; si no, o si la cotización ya no se puede cobrar,
> la confirmación o el mensaje de siempre. Sin turno, espera a abrirlo. Cobrada ESA cotización,
> el aviso verde ofrece «Volver a {{backLabel}}» («Volver» sin etiqueta), que se limpia al
> empezar otra venta. La caja no sabe quién llama: el enlace pide el comportamiento.
> Desde F10-RESTO-CUENTAS, ANTES de cobrar (con el carrito todavía con esa cotización) una franja
> dice «Cobrando: {{backLabel}} · {{backNote}}» con «Volver a {{backLabel}}», que suelta la
> cotización del carrito; y DESPUÉS de cobrar, la franja verde pinta las anotaciones con énfasis
> en grande y las demás en chico debajo, una por renglón («Unión de: …», «Cuenta 2 de 4», «Cobradas: 2 de 4»).
> «Cobradas» lleva `printed: false`: se ve en la caja y no sale en el ticket (control interno).

> **La cotización que se cobra tal cual (F9-RESTO-40, 2026-11-28):** `QuoteForSale.chargeAsIs`
> (la pone el módulo que emitió la cotización; ausente = `false`) viaja al carrito con
> `loadQuoteIntoCart` (`cart.store.ts`: `chargeAsIs` y `quoteFolio`, guardados con el carrito;
> `clear()` los suelta). Con la marca, el store no agrega, no quita ni cambia cantidad o
> presentación (tampoco un escaneo que seguía en la fila), y la pantalla lo dice: el buscador y
> la cámara ceden su lugar al aviso «COT-000009 se cobra tal cual: lo que falte o sobre se
> corrige en su origen.» con «Soltar la cotización» (vacía el carrito; la cotización sigue
> abierta); los renglones van sin «×», sin teclado, con la presentación deshabilitada y sin
> «Vaciar carrito»; el cobro va sin «Aplicar descuento» y con el canal deshabilitado en el de la
> cotización. La confirmación (`quote-load-panel.tsx`, `quoteLoadBlock`) no carga otra
> cotización encima de una tal cual («El carrito ya tiene COT-000009, que se cobra tal cual:
> cóbrala o suéltala primero.») ni una tal cual mezclada o a medias («COT-000009 se cobra tal
> cual: se carga completa y en un carrito vacío.»); el cobro directo de la MISMA cotización que
> el carrito ya lleva abre el cobro sin volcarla otra vez. El 422 `pos.quote_charge_as_is` se
> pinta en el cobro con su `message`. Sin la marca, todo es como antes.

**Acciones:**
- Escanear código de barras con cámara (`@zxing/browser`)
- Búsqueda predictiva por SKU/nombre/servicio, o folio `COT-…` para cargar una cotización
- Acceso rápido a productos favoritos (configurables)
- Ajustar cantidad por línea (+/−)
- Eliminar línea
- Aplicar descuento global (botón emerge antes del COBRAR si tiene permiso)
- Vaciar carrito (con confirmación)
- Click COBRAR → abre modal
- **Efectivo** (a la derecha de la barra del turno, F10-CASHMOV-04) → abre «Entradas y retiros de efectivo»; ver § 9.4

**Selector de presentación al agregar producto:**
- Si el producto tiene varias presentaciones **vendibles**, aparece un selector inline (radio buttons o botones segmentados) tras escanear/elegir. La presentación marcada como `is_default_sale=true` viene pre-seleccionada.
- El escaneo de un código de barras que coincida con el `barcode` de una presentación específica salta directamente a esa presentación (sin selector).
- El POS muestra el **precio** de la presentación seleccionada (ej: Caja 1L = $35, Vaso 200ml = $10).

**Numpad inteligente (cantidades enteras vs decimales):**
- Cuando la presentación elegida tiene `allow_fractional_input = false`, el numpad **oculta el botón `.`** → el cajero NO puede ingresar decimales por accidente. Aplica a: pastillas, cajas, blisters, frascos cerrados, rollos.
- Cuando es `true` (líquidos a granel, productos a peso, cable por metro), el numpad incluye el `.` y acepta hasta 4 decimales en el input.
- Si el cajero intenta pegar texto con punto decimal en una presentación entera, el sistema lo trunca con mensaje informativo: *"Esta presentación solo acepta cantidades enteras."*

**Productos compuestos:**
- Se ven y suman al carrito como cualquier producto.
- Internamente, al COBRAR, el sistema **expande la composición** y descuenta los componentes en transacción atómica (ver [CU-MOV-01](CASOS_DE_USO.md#cu-mov-01--registrar-una-entrada)).
- Si algún componente no tiene stock suficiente en el almacén del POS → la venta falla con mensaje claro indicando qué componente falta y cuántas unidades son posibles con el stock actual.
- El stock visible del compuesto en el POS es el **calculado en vivo**: `min(stock_componente_i / qty_i)`.

> **Impuestos en el carrito (F4-TAX-17, 2026-09-06), dos disposiciones:** con precio final
> (`included`, México y la UE) el carrito muestra el **TOTAL** grande y debajo «IVA 16%
> incluido $6.21»; con impuesto agregado (`excluded`, Canadá y EE. UU.) muestra Subtotal,
> una fila por componente («GST 5%», «PST 7%») y el TOTAL con el impuesto sumado. El
> desglose sale de `splitLineTax` de shared, la misma aritmética que el servidor.

**Casos de uso relacionados:** [CU-POS-01](CASOS_DE_USO.md#cu-pos-01--realizar-una-venta) · [CU-POS-05](CASOS_DE_USO.md#cu-pos-05--cargar-una-cotización-en-la-venta)

---

### 9.2 Modal de cobro

> **F4-TAX-17 (2026-09-06):** el modal repite el desglose del carrito (Subtotal +
> componentes + Total en `excluded`; Total + «IVA 16% incluido» en `included`) y cobra el
> TOTAL con impuesto: el vuelto y el faltante salen de ahí. El ticket (F4-TAX-12/13) imprime
> Descuento / Subtotal (base) / una fila por componente / Total; en `excluded` las líneas
> van a precio neto (CRA) y en `included` a precio final (LFPC).
>
> **F4-DISC (2026-09-09):** botón «Aplicar descuento» —solo si el Admin definió el código en
> Mi perfil— que abre «Descuento» (importe con moneda y dos decimales, hint «Tope del
> negocio: N % del subtotal»), «Código de autorización» (oculto, numérico, 4 a 8 dígitos),
> «Motivo (opcional)» y «Quitar descuento». Con un importe válido aparecen «Subtotal» y
> «Descuento −$x» sobre el Total, el impuesto incluido se recalcula y el vuelto sale del total
> descontado. Un importe con coma, mayor que el subtotal o que el tope, o sin código, se marca
> y BLOQUEA Cobrar: nunca se descarta en silencio. El servidor verifica el código (403 si
> falla; cinco fallos → 429 por 15 minutos) y prorratea el importe entre las líneas.
>
> **F4-TAXMARK (2026-09-10):** cuando el ticket mezcla dos o más grupos de impuesto (GST 5% y
> HST 13% en Canadá; IVA 16% y exento en una farmacia), cada línea lleva una letra tras el
> importe («CA$6.00  A») y bajo el Total va la leyenda en gris chico («A = GST 5%», «B = HST
> 13%»); con un solo grupo el papel no cambia. El registro fiscal sale con su nombre según el
> país del negocio («RFC: DNO010203AB4», «GST/HST No.: 123456789 RT0001»), y la casilla de
> Configuración del ticket y el campo de Datos del negocio se llaman igual.
>
> **El papel con descuento (Carlos, 2026-09-09):** cada línea se imprime a PRECIO DE LISTA
> (precio × cantidad), nunca ya descontada —si no, las líneas sumaban el total final y abajo
> volvía a aparecer «Descuento»—. El pie dice Subtotal (Σ líneas) → Descuento → Base
> gravable → una fila por impuesto → Total, y las dos restas cierran a la vista; sin
> descuento, el pie sigue siendo el de F4-TAX-12 (la base como «Subtotal»). El prorrateo por
> línea vive en `sale_items.discount` para rentabilidad y devoluciones, no en el papel.

```
┌──────────────────────────────────────────────────┐
│           Cobrar — Total $60.00                  │
├──────────────────────────────────────────────────┤
│                                                  │
│   Método de pago                                 │
│   ┌─────────┐ ┌─────────┐ ┌─────────────┐       │
│   │ 💵      │ │ 💳      │ │ 🏦          │       │
│   │Efectivo │ │Tarjeta  │ │Transferencia│       │
│   └─────────┘ └─────────┘ └─────────────┘       │
│                                                  │
│   ─── Efectivo seleccionado ───                  │
│                                                  │
│   Monto recibido                                 │
│   ($_____________)                              │
│                                                  │
│   Vuelto: $40.00                                 │
│                                                  │
│   ☐ Enviar ticket por email a:                  │
│   (___________________________)                 │
│                                                  │
│   ☑ Imprimir ticket                             │
│                                                  │
│                [Cancelar]  [Confirmar venta]     │
└──────────────────────────────────────────────────┘
```

Después de confirmar:
- Toast "Venta VTA-004523 registrada" — el folio sale de la serie `VTA` del tenant
  (`tenant_sequences`, el mismo mecanismo que `ENT`/`SAL`/`INV`), nunca un contador suelto
- Auto-imprime ticket
- Limpia carrito y vuelve a la pantalla principal lista para la siguiente venta

> **Canal de venta (F10-CHANNEL-09, 2026-11-28):** SOLO si el negocio tiene al menos un
> canal activo, arriba de «Cómo paga» va el select **«Canal de venta»** con el canal por
> omisión ya elegido («Sin canal» solo si no hay por omisión). Elegir un canal con método de
> pago por omisión lo preselecciona; con tipo `delivery_app` aparece **«Número de pedido»**
> (hasta 40, opcional) y viaja como `channelRef`. El canal vive en el carrito (se guarda con
> él, se limpia al cobrar) y una cotización cargada trae el suyo. Sin canales, el modal y su
> `POST` son los de antes. Los canales activos se piden al abrir la caja y quedan en caché
> 5 minutos: cobrar no repite la consulta.
>
> **Idempotencia (F4-SALE-02):** al abrirse el modal se genera una `Idempotency-Key`;
> un doble tap en «Confirmar venta» devuelve **la misma venta** (200), no una duplicada.
> Un 409 de stock concurrente cae SOBRE el modal, nunca se traga (lección del confirm
> mudo de F3).

---

### 9.3 Historial de ventas

**Ruta:** `/pos/sales` · **Permiso:** `pos:view`

> **Canal (F10-CHANNEL-10, 2026-11-28):** si el negocio tiene canales, la tabla suma la
> columna **«Canal»** (después de «Pago»: «Uber Eats · 4F2A», o «—» sin canal) y la barra el
> filtro **«Canal»** («Todos», cada canal y «Sin canal»), que manda `channelId` (un id o
> `none`). Sin canales, ni la columna ni el filtro existen.

> **`pos:view` nace en F4-DB-03.** Esta vista lo exigía desde el diseño original y el
> permiso **no existía** en el catálogo (fantasma detectado en la atomización de F4,
> 2026-08-20): se crea ahí, no se hereda el hueco. La columna es el **folio `VTA-…`**,
> no un número suelto.
>
> **Construido (2026-08-21):** el filtro es por **estado** y va contra el servidor —
> el historial son miles de filas y filtrar en el cliente solo acotaría la página que
> ya llegó. Los filtros por fecha, vendedor y turno **existen en el API**
> (`listSalesQuerySchema`) y no en la pantalla: se agregan cuando alguien los pida,
> no por simetría con un wireframe.

```
┌────────────────────────────────────────────────────────────────┐
│  POS > Historial de ventas                                     │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│   Estado: ▼ Todas                                              │
│                                                                │
│  ┌──────────────────────────────────────────────────────────┐ │
│  │ Folio      │ Fecha       │ Vendió │ Pago     │ Descuento│ Total  │…│ │
│  ├──────────────────────────────────────────────────────────────────┤ │
│  │ VTA-000003 │ 21/8, 14:30 │ María  │ Efectivo │   −$5.00 │ $60.00 │…│ │
│  │ VTA-000002 │ 21/8, 14:15 │ María  │ Tarjeta  │     —    │$145.00 │…│ │
│  │ VTA-000001 │ 21/8, 13:50 │ Pedro  │ Efectivo │     —    │ $80.00 │…│ │
│  │            │             │        │ ANULADA  │          │        │…│ │
│  └──────────────────────────────────────────────────────────┘ │
│                                                                │
│   ← Anterior   Página 1 de 3   Siguiente →                     │
└────────────────────────────────────────────────────────────────┘
```

> **F4-DISC (2026-09-09):** la columna «Descuento» va pegada al Total, con signo; sin
> descuento, el guion (como el código de barras).

**Las anuladas se VEN, marcadas.** Esconderlas por defecto sería tentador —«ruido»— y
es lo contrario de lo que necesita quien busca una venta que no cuadra: encontrarla
justo cuando está anulada. El filtro existe para acotar, no para tapar.

**Acciones por fila:**
- **Reimprimir** — se ofrece SIEMPRE, incluso sobre una venta anulada: reimprimir es
  LEER, y quien reclama trae en la mano el ticket de la que se anuló
- **Anular** — gateado por `pos:cancel`, que NO está en el rol de mostrador. Pide un
  motivo ANTES del clic (mínimo 3 caracteres) en vez de dejar chocar con el 422, y no
  se ofrece sobre una venta ya anulada: el API contesta 409 y el botón mentiría

---

### 9.4 Cierre de caja

**Ruta:** `/pos/close` · **Permiso:** `pos:sell`

```
┌────────────────────────────────────────────────────────────────┐
│ 🛒 Punto de venta · Sucursal Centro · Turno abierto desde 8:45  [Efectivo] │
├────────────────────────────────────────────────────────────────┤
│  Cierre de turno                                               │
│                                                                │
│   Fondo inicial                              $500.00           │
│   Efectivo (3 ventas)                        $430.50           │
│   Tarjeta (1 venta)                           $80.00           │
│   Entradas de efectivo                      +$200.00           │
│   Retiros de efectivo                       −$500.00           │
│   Gastos en efectivo (1 gasto)               −$90.00           │
│     GAS-000012 · Rollos de papel · Registró Ana Pérez  −$90.00 │
│   ─────────────────────────────────────────────────            │
│   Efectivo esperado                          $540.50           │
│                                                                │
│   Efectivo contado en caja  [$ ________ MXN]                   │
│   Diferencia: $0.00                                            │
│   Nota (opcional)  [________________________________]          │
│                                                                │
│   [Cerrar turno]                                               │
└────────────────────────────────────────────────────────────────┘
```

> El cierre guarda **declarado, calculado y diferencia** — la diferencia se registra,
> no se bloquea (F4-CASHBOX-02). Un turno cerrado no vende.
>
> **F10-CASHMOV-05:** el esperado que manda el API es fondo + ventas en efectivo +
> entradas − retiros − gastos del cajón. «Entradas de efectivo» y «Retiros de
> efectivo» van entre las ventas y los gastos, con el signo a la vista, y **solo
> aparecen si valen algo**: en cero, o con un API anterior que no manda `cashIn` ni
> `cashOut`, la pantalla queda como antes.

**Entradas y retiros de efectivo** (F10-CASHMOV-04, `cash-movement-dialog.tsx`). El
botón **Efectivo** de la barra del turno —en la venta y en el cierre— abre un diálogo:

```
┌─ Entradas y retiros de efectivo ───────────────────────── ✕ ─┐
│ Tipo     [ Entrada ] [■ Retiro ■]                            │
│ Importe [$ 500.00 MXN]        Motivo [A la caja fuerte ▾]    │
│ Nota (opcional) [Bolsa 14_____________________________]      │
│ Código de autorización [••••]                                │
│ [Registrar retiro]  [Cerrar]                                 │
│ ── Movimientos del turno ─────────────────────────────────── │
│ [Entrada] Fondo para cambio        +$200.00  Anular          │
│   12:05 · Registró Luis Ramírez                              │
│ [Retiro] A la caja fuerte [Anulado]  ~~−$500.00~~            │
│   11:30 · Registró Luis Ramírez · Anuló Ana Pérez: duplicado │
└──────────────────────────────────────────────────────────────┘
```

| Pieza | Regla |
|---|---|
| **Tipo y motivo** | Entrada: «Fondo para cambio», «De la caja fuerte», «Aportación del dueño», «Otro» (F10-CASHREASON-09: los espejos de los traslados). Retiro: «A la caja fuerte», «Depósito al banco», «Retiro del dueño», «Otro». La etiqueta es por tipo (`pos.cashMovement.reasons.<tipo>.<motivo>`), también en la lista y en el detalle de «Cierres de turno». La lista cambia con el tipo y solo «Otro» se conserva al cambiarlo; con «Otro» la nota (máx. 300) es obligatoria. |
| **Código de autorización** | Solo en un retiro y solo si `user.tenant.discountCodeSetAt` existe. Misma etiqueta, ayuda y validación que el descuento del cobro; solo viaja si se pidió. |
| **Registrar** | `POST /pos/session/movements` con el importe como número. El diálogo no se cierra: el movimiento aparece en la lista. Refresca el arqueo y la lista. El error del API (p. ej. el retiro que deja el esperado debajo de cero) se dice con sus palabras, arriba del formulario. |
| **Lista y «Anular»** | Del más nuevo al más viejo, con tipo, motivo, importe con signo, nota, hora y quién. Anular pide motivo (mín. 3) y, si el negocio tiene código, el código **solo para una entrada** (bajar el esperado). Uno anulado se ve tachado, con quién lo anuló y por qué, y ya no ofrece «Anular». |
| **Catálogo de Gastos** (F10-CASHREASON-08, F10-CASHCAT) | Solo con `usePlan().hasModule("expenses")` se pide `GET /expenses/cashbox/categories`; sin el módulo, el diálogo es el de arriba, con la lista fija. Con el módulo, SOLO catálogo activo y con «Desde la caja»: en un retiro, `<optgroup>` «Categorías de retiro» (las de retiro) y «Tus gastos» (las de gasto), y, debajo de «Motivo», una leyenda por lo elegido (F10-CASHCAT-09): «Queda registrado como gasto: baja la utilidad.» con uno de «Tus gastos»; «Solo saca efectivo del cajón: no cambia la utilidad.» o, con «Afecta la utilidad», «No queda como gasto, pero baja la utilidad.» con uno de retiro; «Solo mete efectivo al cajón: no cambia la utilidad.» o «No es una venta, pero sube la utilidad.» con uno de entrada; la lista fija no lleva leyenda; en una entrada, `<optgroup>` «Categorías de entrada». Cada lista trae solo lo que el ROL del usuario ve (F10-CASHCAT bloque 2). Un grupo vacío no se pinta; sin ningún motivo para el tipo, el aviso «No hay motivos disponibles en la caja. Pídele al administrador que los active en Gastos › Categorías.» y «Registrar» deshabilitado; si el catálogo no carga, «No pudimos cargar los motivos de la caja.». Con `needsNote` (el «Otro» sembrado), la nota es obligatoria. | Un gasto es `POST /expenses/cashbox` con la cabecera `Idempotency-Key` (nace al abrir el diálogo y se renueva tras cada respuesta del API), pide el código como un retiro y su botón dice «Registrar gasto»; nunca crea un movimiento. Un traslado es `POST /expenses/cashbox/withdrawals`, con el código. Una entrada es `POST /expenses/cashbox/entries`, sin código. El botón se deshabilita mientras la petición está pendiente. |
| **Gastos en la lista** | La lista intercala `payments` de `GET /pos/session/movements`: «Gasto · Hielo · −$80.00» (las etiquetas son solo «Entrada», «Retiro» y «Gasto»), con hora, quién y folio; la nota, si difiere de la categoría. «Anular» solo si `cancelable` (propio y con el turno abierto): `POST /expenses/cashbox/:id/cancel` con motivo, sin código. Una entrada con `category` dice su nombre en lugar de «Otro», también en el detalle de «Cierres de turno». | El cierre muestra la categoría de cada gasto del cajón («GAS-000080 · Hielo»), sin repetirla cuando es su descripción. |

Los movimientos se piden **al abrir el diálogo**, no al cargar la venta.

**Casos de uso relacionados:** [CU-POS-01](CASOS_DE_USO.md#cu-pos-01--realizar-una-venta) · [CU-POS-02](CASOS_DE_USO.md#cu-pos-02--anular-venta) · [CU-POS-03](CASOS_DE_USO.md#cu-pos-03--cierre-de-caja)

---

### 9.5 Cotización

**Ruta:** `/pos/quotes` (listado) · `/pos/quotes/new` (nueva) · **Permiso:** `pos:quote`

> **Adelantada de F9 a F4 (decisión de Carlos, 2026-08-20):** el caso que la trae es un
> **mostrador de recepción antes de la caja** — alguien arma la lista, imprime un ticket
> con folio `COT-…`, y el cliente pasa a caja donde el folio carga todo sin recapturar.
> En el futuro, el módulo de médicos de F9 genera el mismo folio desde una receta.
> Tres decisiones la definen: **(1)** permiso propio `pos:quote`, distinto de `pos:sell`
> — la recepción cotiza sin poder cobrar; **(2)** **no exige turno de caja** — no toca
> dinero ni stock, opera contra el almacén asignado del cotizador; **(3)** **no congela
> precios ni maneja vigencia** — los precios impresos son de referencia y al cargarla en
> el POS se **recalculan con el catálogo vigente**. — `topic_key: sellpoint/f4-atomizacion`

```
┌─────────────────────────────────────────────────────────────────┐
│  📋 Cotización — {Almacén Centro}              {Recepción R. ▼} │
├──────────────────────────────────────────┬──────────────────────┤
│                                          │                      │
│  📷 [   Escanear con cámara    ]         │      COTIZACIÓN      │
│                                          │                      │
│  🔍 (Buscar producto o servicio...)      │  ┌────────────────┐  │
│                                          │  │ Paracetamol    │  │
│  ─── Acceso rápido ───                   │  │ 1 × $15.00     │  │
│  (la misma maquinaria del carrito        │  │ [- 1 +]    🗑  │  │
│   de venta: presentaciones, numpad,      │  ├────────────────┤  │
│   compuestos — sin cobro)                │  │ Consulta gral. │  │
│                                          │  │ 1 × $250.00    │  │
│                                          │  └────────────────┘  │
│                                          │                      │
│                                          │  Total ref.: $265.00 │
│                                          │                      │
│                                          │  [🗑 Vaciar]         │
│                                          │  [📋 GENERAR COTIZACIÓN] │
└──────────────────────────────────────────┴──────────────────────┘
```

**Acciones:**
- «Generar cotización» → folio `COT-000001` (serie propia por tenant) + ticket 58/80 mm
  con la marca **COTIZACIÓN**, precios de referencia y la leyenda *«el precio final se
  calcula en caja»* — nunca parece un comprobante de venta
- Listado en `/pos/quotes` con búsqueda por folio y estado (`open` / `loaded` / `canceled`)
  y, desde F9-RESTO-29, el filtro **Origen** («Del mostrador», «De un módulo», «Todas»;
  `origin=direct|module|all`), que ABRE en «Del mostrador»: las cotizaciones que emite un
  módulo (las órdenes del consultorio, las cuentas de las mesas) no llenan la lista. Con un
  folio escrito, el API busca en todas y la lista no esconde nada de lo que devuelve. La
  de un módulo lleva junto al folio el NOMBRE del módulo como lo dice el menú
  (`moduleNameKey` de `lib/modules/nav.ts`: «Consultorio Médico», «Restaurante»), para
  todo módulo y sin importar ninguno (ley 16); una clave desconocida sale tal cual
- Cancelar una cotización abierta
- **No hay botón de cobro**: cobrar es del POS. La cotización se carga allá tecleando su
  folio (§ 9.1); al cobrarse queda `loaded`, vinculada a la venta por `Sale.quote_id`, y
  no puede volver a cargarse (409)
- Una cotización **no escribe un solo `stock_movement`**: es una lista con folio, no una
  operación. Un producto cuyo único stock está **vencido** no se puede cotizar (la misma
  regla que la venta, aplicada en su consulta de disponibilidad — F4-QUOTE-01)

**Casos de uso relacionados:** [CU-POS-04](CASOS_DE_USO.md#cu-pos-04--generar-una-cotización) · [CU-POS-05](CASOS_DE_USO.md#cu-pos-05--cargar-una-cotización-en-la-venta)

**Consulta de precios** (`/price-check`; F10-OFFLINE, 2026-12-24). Para cuando no hay internet o el
servidor no responde: busca por nombre, SKU, código de barras, modelo, talla y color en la copia
que guarda el equipo, y muestra el precio de cada presentación y la ubicación. Es pública (sin
`ProtectedRoute`), porque sin red no hay sesión que comprobar. Se llega con «Consultar precios»
desde el aviso de sin conexión, la pantalla de «No pudimos confirmar tu sesión» y el buscador de la
caja. Arriba dice de cuándo son los precios: en rojo después de 24 h y, a los 7 días, ya no los
muestra. No vende ni cotiza.

---

## 10. Reportes

**Ruta:** `/reports` · **Permiso:** `reports:read`

> **Costo contra precio y Agotados (2026-12-24):** «Costo contra precio» (`/reports/margins`,
> sección Utilidad) compara el precio y el costo de HOY, sin impuesto, por presentación: utilidad,
> margen % y estado (Pierdes, Sin ganancia, Margen bajo, Bien, Sin costo, Sin precio). Abre con el
> margen más bajo arriba; lo que no tiene margen va al final. «Agotados» (`/reports/out-of-stock`,
> sección Inventario) lista lo activo y no compuesto sin existencias, tenga mínimo o no, con última
> venta, vendido en 30 días y mínimo. Con `products:manage` se eligen varios y se desactivan con
> confirmación. No es el «Agotados» del panel, que solo cuenta lo que tiene mínimo. El catálogo trae
> solo los activos; «Solo desactivados» muestra los retirados y permite reactivarlos.
>
> **Ventas por canal (F10-CHANNEL-10, 2026-11-28):** en Reportes › Ventas, si el negocio
> tiene canales: columna **«Canal»** (después de «Pago», con el número de pedido), filtro
> **«Canal»** («Todos», cada canal, «Sin canal») y, debajo del pie de formas de pago, el pie
> **«Por canal»** (de mayor a menor, «Sin canal» al final; suma lo mismo que el de pagos). El
> Excel agrega «Canal» y «Referencia» al final. Desde el backoffice no hay filtro de canal
> (el catálogo sería el del admin): la columna y el pie salen si las ventas traen canal.
> «Ventas por producto» y «por servicio» no filtran por canal (400 si llega `channelId`).

> **Sincronía pre-F5 (2026-08-21):** el permiso decía `reports:view`, que **nunca
> existió** — el catálogo real tiene `reports:read` (en producción desde la migración
> `20260821180000`, asignado a TenantAdmin/Manager/Viewer; POS_Seller no). Manda el
> código. Y **no hay `reports:export`**: exportar es leer, el mismo criterio que
> «reimprimir es leer» del historial de F4.
>
> El hub pasa de 6 a **8 tarjetas** (entran Vencimientos y En tránsito, herencias de
> F3), con **tres comportamientos** distintos (verificado contra el código al cerrar F5,
> F5-DOCS-01):
>
> · **Pantalla propia** — Stock y Ventas: consultas con filtros que no existen en ningún
>   otro lado.
> · **Descarga directa** — Catálogo, Almacenes y Usuarios: una tabla acá duplicaría los
>   listados que ya existen en Catálogo y Sistema.
> · **Enlace a una pantalla que ya existe** — Kardex (`/catalog/products`), Vencimientos
>   (`/movements/expiring`) y En tránsito (`/movements/transfers`), donde vive el botón de
>   exportar.
>
> **Kardex enlaza y Catálogo descarga**, y no al revés como decía este documento antes de
> construirlo: el kardex necesita un producto ELEGIDO —una pantalla nueva pediría el mismo
> buscador que el catálogo ya tiene—, mientras que el catálogo completo se baja de un
> golpe y no hay nada que elegir.

```
┌────────────────────────────────────────────────────────────────┐
│  Reportes                                                      │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│  ┌─────────────────────┐  ┌─────────────────────┐             │
│  │ 📦 Stock por almacén│  │ 💰 Ventas           │             │
│  │ Valorizado (costo   │  │ Por período /       │             │
│  │ promedio) + alertas │  │ vendedor / método   │             │
│  └─────────────────────┘  └─────────────────────┘             │
│                                                                │
│  ┌─────────────────────┐  ┌─────────────────────┐             │
│  │ 📜 Kardex           │  │ ⏰ Vencimientos     │             │
│  │ → abre el catálogo  │  │ → abre la pantalla, │             │
│  │   (elige producto)  │  │   con su exportar   │             │
│  └─────────────────────┘  └─────────────────────┘             │
│                                                                │
│  ┌─────────────────────┐  ┌─────────────────────┐             │
│  │ 🚚 En tránsito      │  │ 📋 Catálogo         │             │
│  │ → abre traspasos,   │  │ 📤 descarga directa │             │
│  │   con su exportar   │  │   (campos dinámicos)│             │
│  └─────────────────────┘  └─────────────────────┘             │
│                                                                │
│  ┌─────────────────────┐  ┌─────────────────────┐             │
│  │ 🏬 Almacenes        │  │ 👥 Usuarios         │             │
│  │ 📤 descarga directa │  │ 📤 descarga directa │             │
│  └─────────────────────┘  └─────────────────────┘             │
└────────────────────────────────────────────────────────────────┘
```

**Patrón común de cada reporte con pantalla (stock, ventas):**

```
┌────────────────────────────────────────────────────────────────┐
│  Reportes > Stock por almacén                                  │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│  ─── Filtros ───                                               │
│   Almacén: ▼ Todos          Categoría: ▼ Todas                │
│   ☑ Solo productos bajo stock mínimo                          │
│   ☐ Detalle por lote y ubicación (con caducidad)              │
│                                                                │
│   [Aplicar filtros]  [Limpiar]  [📤 Exportar Excel]           │
│                                                                │
│  ┌──────────────────────────────────────────────────────────┐ │
│  │ {Tabla server-side con paginación y ordenamiento}        │ │
│  └──────────────────────────────────────────────────────────┘ │
│                                                                │
│  ◄ 1 2 3 ►            Mostrando 1-50 de 1,250                 │
└────────────────────────────────────────────────────────────────┘
```

> **Exportar Excel es SÍNCRONO con tope de filas** (~10.000): superarlo devuelve un
> mensaje que pide acotar filtros — nunca un truncado silencioso, porque un Excel
> cortado se lee como completo. El export baja con los MISMOS filtros que la tabla
> muestra. El asíncrono con cola quedó diferido (FLUJOS §8).
>
> **El detalle por lote (2026-08-24)** baja producto × almacén × lote × ubicación con
> caducidad, solo productos que controlan lotes: el almacenaje contempla la ubicación
> además del lote y la caducidad (directiva de Carlos). Misma consulta que la tab
> «Stock por almacén» del producto — no una segunda implementación.

**Casos de uso relacionados:** [CU-REP-01](CASOS_DE_USO.md) (stock valorizado),
CU-REP-02 (catálogo), CU-REP-03 (ventas), CU-REP-04 (kardex), CU-REP-05 (exports
directos: usuarios, almacenes, vencimientos, tránsito).

---

## 11. Sistema

### 11.1 Usuarios

**Ruta:** `/system/users` · **Permiso:** `users:manage` (solo TenantAdmin)

```
┌────────────────────────────────────────────────────────────────┐
│  Sistema > Usuarios                                            │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│  🔍 (Buscar...)                       [➕ Nuevo usuario]      │
│                                                                │
│  ┌──────────────────────────────────────────────────────────────┐ │
│  │# Empp│Nombre       │Roles  │Alcance              │Estado │ │
│  ├──────────────────────────────────────────────────────────────┤ │
│  │ 001  │Juan Pérez   │Admin  │Todos los almacenes  │  ●   │ │
│  │ 002  │María López  │Manager│Centro, Sur          │  ●   │ │
│  │ 003  │Pedro García │POS    │Norte                │  ○   │ │
│  │ 004  │Ana Ruiz     │Viewer │Todos (sin scope)    │  ●   │ │
│  └──────────────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────┘
```

**Form de creación/edición:**

```
┌────────────────────────────────────────────────────────────────┐
│  Nuevo usuario                                                 │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│   Número de empleado *                                         │
│   (___________________)                                       │
│                                                                │
│   Nombre *                Apellido paterno *                   │
│   (las etiquetas y cuántas casillas de apellido salen del PAÍS  │
│    del negocio — F1-NAME; en EE. UU. es una sola: «Apellido»)   │
│   (___________________)   (___________________)               │
│                                                                │
│   Apellido materno                                             │
│   (___________________)                                       │
│                                                                │
│   Email *                                                      │
│   (_________________________________________________)          │
│                                                                │
│   Roles asignados *                                            │
│   ☐ TenantAdmin                                               │
│   ☑ Manager                                                   │
│   ☐ POS_Seller                                                │
│   ☐ Viewer                                                    │
│                                                                │
│  ─── Alcance por almacén ────────────────────                  │
│                                                                │
│   ℹ️ Si no seleccionas ninguno, el usuario tendrá acceso       │
│      a TODOS los almacenes del tenant.                         │
│                                                                │
│   ☑ Sucursal Centro                                           │
│   ☐ Sucursal Norte                                            │
│   ☑ Sucursal Sur                                              │
│   ☐ Bodega Central                                            │
│                                                                │
│   ℹ️ El usuario recibirá un email para definir su password    │
│                                                                │
│                  [Cancelar]  [Crear y enviar invitación]       │
└────────────────────────────────────────────────────────────────┘
```

**«Exigir passkey» (F10-PASSKEY-03, 2026-12-22).** Última casilla del formulario, en «Seguridad
al entrar», al invitar y al editar. Si la persona ya tiene cuenta y no tiene passkey, al marcarla
avisa que se cierra su sesión. En uno mismo sin passkey, la casilla sale apagada y dice cómo
registrarla. El listado muestra junto al estado «Con passkey» o «Falta su passkey».

**«Solo desde equipos autorizados» (F10-PASSKEY-05, 2026-12-22).** Debajo de la anterior, solo si
el negocio tiene el módulo `trusted_devices` (desde Pro). Se apaga cuando los roles marcados
administran usuarios. El listado lo muestra como «Solo equipos autorizados».

**Sistema → Equipos autorizados** (`/system/devices`, permiso `users:manage`). Arriba, las
solicitudes en espera con su código, quién la pide, el navegador y la hora, con «Aprobar» y
«Rechazar». Abajo, la tabla de equipos: nombre, quién puede entrar («Todos» o los primeros dos
nombres), navegador, último uso y quién lo autorizó, con «Editar» y «Quitar». Al autorizar, aprobar
o editar, la casilla «Solo algunas personas» abre la lista de usuarios; quien pidió el permiso ya
viene marcado (F10-PASSKEY-07, 2026-12-24). «Autorizar este equipo» aparece mientras el navegador en uso no lo
esté. La lista se actualiza sola cada 20 s mientras la pantalla está a la vista.

**Sistema → Inicios de sesión** (`/system/sign-ins`, permiso `users:manage`, módulo
`sign_in_history` desde Plus; F10-SIGNINS, 2026-12-24). Filtros: usuario, resultado (Entró / No
entró) y rango de fechas en la hora del negocio. Tabla, de lo más reciente a lo más antiguo: fecha y
hora, usuario, resultado, dispositivo, navegador, ubicación (solo el país) e IP. En rojo, los
intentos con la contraseña correcta que no entraron. Sin el módulo, el enlace no aparece y la URL
dice desde qué plan se incluye.

> **Nota:** si el rol asignado incluye `TenantAdmin`, la sección "Alcance por almacén" se deshabilita automáticamente con la leyenda: *"TenantAdmin tiene acceso a todos los almacenes (no se puede limitar)"*.

**Acciones (TenantAdmin):**
- Crear usuario (envía email)
- Editar (cambiar nombre, roles, número de empleado, **alcance de almacenes**)
- Reenviar invitación
- Suspender / reactivar (toggle)
- Reset de password (envía link)

**Vista de detalle / edición** — incluye un tab adicional **"Alcance"** para gestionar la asignación de almacenes sin tocar el resto del perfil:

```
┌────────────────────────────────────────────────────────────────┐
│  Sistema > Usuarios > María López                              │
├────────────────────────────────────────────────────────────────┤
│   [Datos]  [Roles]  [Alcance ●]  [Sesiones]                   │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│   Alcance por almacén                                          │
│   ───────────────────                                          │
│                                                                │
│   María López puede operar en los siguientes almacenes:        │
│                                                                │
│   ☑ Sucursal Centro      (3,420 productos · 1 POS activo)     │
│   ☐ Sucursal Norte       (2,180 productos)                    │
│   ☑ Sucursal Sur         (4,100 productos · 1 POS activo)     │
│   ☐ Bodega Central       (12,500 productos)                   │
│                                                                │
│   [Seleccionar todos]  [Limpiar]                              │
│                                                                │
│   ⚠️ Si María tiene una sesión POS abierta en un almacén que   │
│      acabas de desmarcar, perderá acceso en su próxima         │
│      acción.                                                   │
│                                                                │
│                                          [Guardar alcance]     │
└────────────────────────────────────────────────────────────────┘
```

---

### 11.2 Roles y Permisos

**Ruta:** `/system/roles` · **Permiso:** `roles:manage` (solo TenantAdmin)

```
┌────────────────────────────────────────────────────────────────┐
│  Sistema > Roles y Permisos                                    │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│  ┌──────────────┬───────────────────────────────────────────┐ │
│  │ ROLES        │  Permisos del rol seleccionado            │ │
│  ├──────────────┼───────────────────────────────────────────┤ │
│  │ • TenantAdmin│  ─── Catálogo ───                         │ │
│  │ • Manager  ✓ │   ☑ products:read                          │ │
│  │ • POS_Seller │   ☑ products:manage                         │ │
│  │ • Viewer     │   ☐ catalogs:manage                  │ │
│  │              │                                           │ │
│  │ [+ Nuevo rol]│  ─── Almacenes ───                        │ │
│  │              │   ☑ warehouses:read                       │ │
│  │              │   ☑ warehouses:write                      │ │
│  │              │                                           │ │
│  │              │  ─── Inventario ───                       │ │
│  │              │   ☑ inventory:read                        │ │
│  │              │   ☑ inventory:movement                    │ │
│  │              │   ☑ inventory:manage                      │ │
│  │              │                                           │ │
│  │              │  ─── POS ───                              │ │
│  │              │   ☑ pos:sell                              │ │
│  │              │   ☑ pos:quote                             │ │
│  │              │   ☑ pos:view                              │ │
│  │              │                                           │ │
│  │              │  ─── Reportes ───                         │ │
│  │              │   ☑ reports:read                          │ │
│  │              │                                           │ │
│  │              │  ─── Sistema ───                          │ │
│  │              │   ☐ users:manage                          │ │
│  │              │   ☐ roles:manage                          │ │
│  │              │                                           │ │
│  │              │              [Guardar cambios]            │ │
│  └──────────────┴───────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────┘
```

**Acciones:**
- Crear rol custom
- Editar permisos de cualquier rol (cambios aplican en la siguiente request de cada usuario)
- Eliminar rol (solo si no tiene usuarios asignados)

---

### 11.3 Mi perfil

**Ruta:** `/profile` · **Permiso:** todos los autenticados

> **Tarjeta «Impuestos» (F4-TAX-14, 2026-09-06; solo `tenants:manage`, entre «Datos del
> negocio» y «Ticket»):** el modo («¿El precio de tus artículos ya incluye el impuesto?»,
> con advertencia si el negocio ya tiene ventas), el modo del COSTO («¿El costo de tus
> artículos lo capturas con el impuesto incluido?», F9-COSTMODE-03, 2026-09-11: su propio
> grupo de radios, con advertencia si ya hay costos capturados porque cambiarlo no
> convierte nada), la provincia o el estado si el país los
> usa, y la lista de grupos con sus componentes (código, nombre en el ticket, tasa con
> hasta 4 decimales), marcar el predeterminado, activar/desactivar, agregar y borrar (un
> grupo con artículos responde 409 «lo usan N artículos»). Modo y región se guardan al
> elegir; los grupos con «Guardar impuestos».
>
> **Tarjeta «Descuentos en caja» (F4-DISC, 2026-09-09; solo `tenants:manage`, después de
> «Impuestos»):** el estado («Sin código: los descuentos están apagados.» o «Código
> configurado el {fecha}. No se muestra: si se olvidó, define uno nuevo.»), «Código de
> autorización (4 a 8 dígitos)» —o «Nuevo código…»— y «Repite el código» (ocultos, solo
> dígitos), «Tope por ticket (opcional)» en % del subtotal (vacío = sin tope), Guardar y
> «Quitar código». El código viaja una vez, se guarda hasheado y nunca se vuelve a mostrar.
>
> **Tarjeta «Canales de venta» (F10-CHANNEL-08, 2026-11-28; solo `tenants:manage`, después
> de «Configuración del ticket»):** tabla con Nombre, Tipo, Pago por omisión y Estado
> (badges «Activo»/«Inactivo» y «Por omisión»), y por renglón Editar, Desactivar/Activar y
> Eliminar. «Agregar canal» abre el formulario en tarjeta («Nuevo canal»/«Editar canal»):
> Nombre (hasta 40), Tipo (Mostrador, En mesa, Para llevar, A domicilio, Aplicación de
> reparto, Otro), Método de pago por omisión («Ninguno», Efectivo, Tarjeta, Transferencia),
> «Usar por omisión» y «Activo». Al dar de alta, «Sugerencias» llena el formulario con los
> genéricos traducidos y las aplicaciones del país (`lib/pos/suggested-channels.ts`: MX Uber
> Eats, Rappi y DiDi Food; CA Uber Eats, DoorDash y SkipTheDishes), con Transferencia para las
> aplicaciones; las que ya existen no se ofrecen. Borrar uno en uso muestra el 409
> `pos.channel_in_use` con su mensaje. Hasta 20 canales. Sin canales, «Mientras no agregues
> uno, la caja cobra como siempre».
>
> **Tipo de negocio (F10-BIZTYPE-06, 2026-11-28; en «Datos del negocio»):** un select justo
> debajo del país (fijo), con las mismas opciones del asistente para ese país. Un negocio sin
> tipo lo ve como **«Sin elegir»**, opción que desaparece cuando elige uno; un tipo guardado
> que su país no ofrece se agrega al final de la lista. Viaja solo si cambió, con «Guardar
> cambios». La tarjeta entera sigue existiendo solo con `tenants:manage`.
>
> **Registro fiscal por país (F1-TAXID, 2026-09-10; en «Datos del negocio»):** el campo
> «RFC» / «GST/HST No.» es **opcional** —vaciarlo lo BORRA, como el teléfono y la meta— y
> lleva el hint con el ejemplo del país. Se normaliza al salir del campo y se valida solo
> cuando CAMBIÓ: un registro viejo mal guardado no impide cambiar el teléfono. Si no cumple
> la regla, el aviso rojo sale ARRIBA con el ejemplo y **se lleva el foco**, así el navegador
> desplaza hasta él (el formulario es largo y el mensaje quedaba fuera de la pantalla —
> Carlos, 2026-09-10); lo mismo hace el 422 del servidor.

```
┌────────────────────────────────────────────────────────────────┐
│  Mi perfil                                                     │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│   Datos personales                                             │
│   ─────────────                                                │
│   Nombre:        Juan Pérez                                    │
│   Empleado:      #001                                          │
│   Email:         juan@farmaciasanjuan.com                      │
│   Roles:         TenantAdmin                                   │
│   Último login:  17/05/2026 09:15                              │
│                                                                │
│                            [✏️ Editar datos]                  │
│                                                                │
│  ─── Cambiar password ──                                       │
│                                                                │
│   Password actual                                              │
│   (___________________)                                       │
│                                                                │
│   Nuevo password                                               │
│   (___________________)                                       │
│                                                                │
│   Confirmar nuevo password                                     │
│   (___________________)                                       │
│                                                                │
│   ℹ️ Cambiar el password cerrará todas tus otras sesiones     │
│                                                                │
│                              [Cambiar password]                │
│                                                                │
│  ─── Sesiones activas ────                                     │
│                                                                │
│   • Chrome · macOS  (Esta sesión)                              │
│     Último uso · Entró · IP                                    │
│   • Safari · iPhone                                   [Cerrar] │
│     Equipo autorizado: Celular de Ana · Último uso · Entró · IP│
│   [Cerrar las demás sesiones]                                  │
│                                                                │
│  ─── Preferencias ────────                                     │
│                                                                │
│   Idioma de la interfaz                                        │
│   ┌────────────────────────────┐                              │
│   │  Español ▾                 │                              │
│   │  ─────────                 │                              │
│   │  Español                   │                              │
│   │  English                   │                              │
│   └────────────────────────────┘                              │
│                                                                │
│   ℹ️ El cambio se aplica de inmediato. Los emails y recibos   │
│      futuros llegan en este idioma.                            │
│                                                                │
│                              [Guardar preferencias]            │
└────────────────────────────────────────────────────────────────┘
```

**Acciones del usuario:**
- Cambiar idioma → `PATCH /me { locale: 'en' }` → refresca traducciones del frontend sin recargar la página.
- Detección inicial: al hacer signup, el sistema toma `Accept-Language` del browser y pre-selecciona el locale soportado más cercano.

**Casos de uso relacionados:** [CU-SYS-05](CASOS_DE_USO.md#cu-sys-05--cambiar-idioma-de-mi-perfil).

---

## 12. Consultorio Médico — Historia clínica

> F9-CLINIC-WEB (2026-09-03) y F9-CLINIC-HC (2026-09-09). Un expediente por VISITA (folio `HCL-`), un tablero de tarjetas y un formulario por tarjeta: nunca un formulario gigante. **22 tarjetas** funcionales: 19 en tres bloques clínicos (Carlos, 2026-09-08: fusionadas desde 25 para que el médico haga menos viajes), cuatro de Órdenes médicas (documentos con folio propio) y **tres de Documentos y seguimiento** (F9-CLINIC-DOC, 2026-09-09: Notas Médicas, Referencias e Interconsultas; Recetas, Estudios y Citas de Seguimiento se retiraron por duplicar Órdenes y Seguimiento, y Archivos Adjuntos se pospuso por almacenamiento). Ya no queda ninguna «Próximamente».

```
┌─────────────────────────────────────────────────────────────────────┐
│ ← Resumen del paciente                                              │
│ Historia clínica                                                     │
│ ┌─────────────────────────────────────────────────────────────────┐ │
│ │ Paciente Prueba   HCL-000004   [Abierta]                        │ │
│ │ [Alergias: Penicilina (Grave)]           ← rojo; gris si negadas│ │
│ │ Edad 36 años · Sexo — · Nacimiento 10/05/1990 · Consulta …      │ │
│ │ ▓▓▓▓░░░░░░░░░░░░  4 de 19 secciones capturadas                  │ │
│ └─────────────────────────────────────────────────────────────────┘ │
│ Interrogatorio  (En progreso · 2 de 10)                             │
│ ┌ Datos Generales ┐ ┌ Motivo de Consulta ┐ ┌ Padecimiento Actual ┐  │
│ │ ○ Pendiente     │ │ ○ Pendiente        │ │ ○ Pendiente         │  │
│ ┌ A. Heredofamiliares ─────┐ ┌ A. Personales Patológicos ┐ …       │
│ │ ✓ Completado             │ │ ○ Pendiente               │          │
│ │ Diabetes: Madre          │ └───────────────────────────┘          │
│ │ De la consulta del 08/09/2026 · confirma o actualiza  │ ← heredada│
│ └──────────────────────────┘                                        │
│ Exploración  (0 de 4)     Somatometría · Signos Vitales ·           │
│                           Exploración Física · Resultados de Estudios│
│ Evaluación y plan (0 de 5) Impresión Diagnóstica · Diagnósticos ·   │
│                           Tratamiento · Plan de Manejo y Pronóstico ·│
│                           Seguimiento y Recomendaciones              │
│ Órdenes médicas           Receta · Orden de Laboratorio ·           │
│                           Estudios Diagnósticos · Órdenes Emitidas   │
│ Documentos y seguimiento · 4 documentos    Notas Médicas ·           │
│                            Referencias · Interconsultas              │
│                                                  [Cerrar consulta]   │
└─────────────────────────────────────────────────────────────────────┘
```

**Las leyes del tablero.** Guardar una tarjeta es Completado aunque falten campos; guardar sin nada es Pendiente (borra la fila). El estado de cada tarjeta se deriva de que exista su fila; «En progreso» vive en el grupo. Los **antecedentes son del paciente**: al abrir una consulta nueva, Datos Generales, AHF, APP, APNP, AGO, Alergias y Medicamentos Actuales llegan copiados de la anterior con la leyenda «De la consulta del {fecha} · confirma o actualiza», y el primer Guardar la quita; signos, exploración y diagnósticos NO se heredan (son del día). **El sexo decide qué se PIDE y el dato qué se MUESTRA**: la tarjeta de Antecedentes Gineco-Obstétricos no se dibuja para un paciente `M`, salvo que ya tenga datos, y el progreso cuenta solo lo visible. Las alergias capturadas suben al encabezado en rojo. **La barra del encabezado mide la historia clínica** (los tres bloques clínicos: «N de 19»); Documentos cuenta lo que hay («Sin documentos», «4 documentos») y nunca dice «Pendiente»: una consulta sin referencias está completa. La próxima cita de Seguimiento sube al **resumen del paciente**, con «No vino a la cita del …» derivado cuando la fecha pasó sin consulta posterior.

**Los formularios, y cómo van rápido.** Cada tarjeta abre una ruta propia (Atrás es Cancelar) con el título, «Paciente · folio», la leyenda de heredada si aplica, el aviso de solo lectura si la consulta está cerrada o es de otro día, y Guardar/Cancelar al pie. Patrones que se repiten:

| Patrón | Dónde | Qué hace |
|---|---|---|
| **«Negados» en un clic** (`NegatedToggle`) | AHF, APP, Alergias («Negadas»), Medicamentos («No toma medicamentos») | Marca una casilla, deshabilita el resto y guarda explícito (`{negated: true}`): «AHF negados» no es «sin AHF». |
| **Checklist de hallazgos** (`FindingsChecklist`) | Aparatos y Sistemas (11 sistemas con sus síntomas cardinales), Exploración Física (12 regiones + habitus) | Botón «Todos negados» / «Todo sin alteraciones» pone cada ítem en normal POR ÍTEM; solo se escribe el hallazgo. |
| **Lista de filas** (`RowList`) | Alergias, Medicamentos, Cirugías/Traumatismos/Hospitalizaciones, Resultados de estudios, Diagnósticos | «+ Agregar …» con el foco en la fila nueva, «Quitar» por fila; la fila sin su dato principal no viaja. |
| **Número con unidad** (`NumberField`) | Somatometría (kg, cm), Signos Vitales (mmHg, lpm, rpm, °C, %, mg/dL), años, G/P/A/C | Letras fuera; coma y punto de más entran y el error lo explica; rango mínimo/máximo con su mensaje. |
| **Lo derivado se pinta, no se guarda** | IMC + categoría OMS (Somatometría), índice tabáquico (APNP), FPP desde la FUM (AGO), semáforo Alto/Bajo/alarma (Signos Vitales) | La aritmética vive en `packages/shared/src/medical-measures.ts`; en el JSON viajan solo los datos medidos. |
| **Catálogo CIE-10** (`Icd10Picker`) | Diagnósticos (una lista: principal, secundarios, diferencial; a lo más un principal) | Se teclea código («j06») o texto sin acentos («faringitis»); elegir llena código y descripción vacía; la captura a mano sigue permitida. El principal precarga «Diagnóstico relacionado» en las órdenes. |
| **Fecha contra la consulta** | Seguimiento y Recomendaciones | La próxima cita no es anterior a la fecha de consulta (no a «hoy»: una consulta vencida se lee, no se captura). |
| **Línea de tiempo** (`RowList` con hora) | Notas Médicas | Hora, tipo (evolución con guía SOAP, procedimiento, observación, contacto telefónico, respuesta de especialista) y texto; sin fecha ni autor por nota: el expediente es de un día y firma el médico. La respuesta del especialista se registra aquí el día que llega. |
| **Carta imprimible** (`LetterSectionForm`) | Referencias, Interconsultas | Misma forma (NOM-004 6.4 y 6.3: prioridad, unidad receptora —obligatoria en la referencia—, servicio, médico, motivo, resumen clínico, impresión diagnóstica con CIE-10, terapéutica); «Traer del expediente» llena solo lo vacío; al guardar la ruta se QUEDA y aparece «Imprimir referencia N» por carta persistida; el PDF (por índice, folio del expediente + número, sin serie propia) se lee e imprime aunque la consulta esté vencida. |

**Lo que la NOM-004-SSA3-2012 pide y dónde vive.** 6.1.1 interrogatorio (ficha de identificación con grupo étnico y religión en Datos Generales; AHF; APP; APNP con tabaquismo, alcoholismo y toxicomanías; padecimiento actual; aparatos y sistemas); 6.1.2 exploración (habitus exterior, signos vitales, peso y talla, regiones); 6.1.3 resultados de estudios; 6.1.4 diagnósticos; 6.1.5 pronóstico (dentro de Plan de Manejo); 6.1.6 indicación terapéutica (Tratamiento; la receta con folio y cobro es una Orden médica).

## 13. Proveedores

> **F9-SUPPCAT (2026-09-12):** Proveedores es un catálogo de primera clase. Vive en el grupo **Catálogos** del menú (Almacenes, Productos, Servicios, Proveedores; Campos y Subcatálogos van aparte en «Catálogos personalizados»), tiene **código** (`PROV-NNN` si el alta no lo trae; único, en MAYÚSCULAS, primero en la ficha y en la tabla, buscable, visible en el selector de compras/órdenes/gastos) y **campos propios** como Almacenes: el catálogo de sistema `suppliers` aparece en «Campos del catálogo» con sus siete estándar (código, nombre, registro fiscal, persona de contacto, teléfono, email, dirección) y lo que se defina ahí se pinta en la ficha con `DynamicForm` y viaja en `attributes`.
>
> F9-SUPPL (2026-09-10). El catálogo de proveedores es **core**: lo comparten Compras y Gastos. *(Hasta el 2026-09-12 el enlace del menú aparecía bajo el primero de los dos grupos que el negocio tuviera (`useModuleNav` deduplica por ruta). Se lee con `suppliers:read`; alta, edición y baja con `suppliers:manage`. No hay candado de módulo: sin Compras ni Gastos no hay enlace, pero la ruta `/suppliers` responde.

```
┌─────────────────────────────────────────────────────────────────────┐
│ Proveedores                                              [ Nuevo ]  │
│ Buscar proveedor [ Código, nombre, registro fiscal, contacto… ]     │
│ ┌──────────┬──────────────────┬──────────────┬────────────┬───────┐ │
│ │ Código   │ Proveedor        │ Registro f.  │ Contacto   │ Estado│ │
│ ├──────────┼──────────────────┼──────────────┼────────────┼───────┤ │
│ │ PROV-002 │ Abarrotes Centro │ —            │ Luis Gómez │Inactivo│ Editar · Eliminar
│ │ PROV-001 │ Distribuidora N. │ DNO900101AB1 │ Rosa Luna  │ Activo│ Editar · Eliminar
│ └──────────┴──────────────────┴──────────────┴────────────┴───────┘ │
│ ⚠ Este proveedor tiene compras o gastos registrados… [Desactivar]   │  ← el 409 al borrar
└─────────────────────────────────────────────────────────────────────┘
```

| Pieza | Qué hace | Regla |
|---|---|---|
| **Listado** (`suppliers-list.tsx`, componente `Table`) | Alfabético, buscador por nombre / registro fiscal / contacto / teléfono / correo, paginado del API, `Badge` Activo/Inactivo. | «Eliminar» pide confirmación; un 409 (tiene compras o gastos) se pinta con el mensaje del API y ofrece **Desactivar** ahí mismo. |
| **Formulario** (`supplier-form.tsx`, skill `sellpoint-forms`) | Tarjeta con rejilla de dos columnas: Nombre o razón social, Registro fiscal, Persona de contacto, Teléfono (`PhonePartsField`), Correo, Dirección, Notas; «Proveedor activo» solo al editar. | La etiqueta y el ejemplo del registro fiscal los decide el país del negocio (`taxIdLabel`/`taxIdExample`); al salir del campo se normaliza y, si ya existe otro con ese registro, **avisa sin bloquear** (`DuplicateSupplierCard`). La edición manda al PATCH solo lo que cambió. |
| **`SupplierPicker`** | UN buscador para Compras y Gastos: busca solo activos con debounce; un clic elige; «Quitar» suelta. Con solo el id trae el nombre por su cuenta. | Es la pieza que F9-EXP-14 y F9-PURCH-11 montan en sus formularios. |

## 14. Gastos

> F9-EXP (2026-09-10). Módulo incluido desde **Basic**. Un gasto es un egreso que no toca inventario: fecha, categoría (18 de fábrica + las del negocio), a quién se le pagó (proveedor del catálogo O beneficiario libre), monto, descuento e impuesto con la aritmética de la venta, y cómo se pagó. **Decisión de Carlos:** un gasto pagado en efectivo del cajón de un turno abierto resta del efectivo esperado al cerrar ese turno.

```
┌─────────────────────────────────────────────────────────────────────┐
│ Gastos                                    [Exportar] [Registrar gasto]│
│ Buscar [ … ]  Estado [Todos▾]  Pago [Todos▾]  Categoría [Todas▾]     │
│ Desde [        ]  Hasta [        ]                                    │
│ ┌ 3 gastos · $1,232.00 │ Impuesto $170 │ Pendiente $116 │ Pagado … ┐│
│ ┌────────────┬──────────┬──────────┬───────────┬────────┬─────────┐ │
│ │ Folio      │ Fecha    │ Categoría│ Proveedor │  Total │ Pago    │ │
│ │ GAS-000003 │ 10/09/26 │ Internet │ Telmex    │ 116.00 │ Pagado  │ Ver
│ │ GAS-000002 │ 10/09/26 │ Renta    │ Don Pepe  │ 116.00 │ Pendiente│ Ver
│ │ GAS-000001 │ 09/09/26 │ Luz      │ CFE       │ ~~58~~ │ Anulado │ Ver
│ └────────────┴──────────┴──────────┴───────────┴────────┴─────────┘ │
└─────────────────────────────────────────────────────────────────────┘
```

| Pieza | Qué hace | Regla |
|---|---|---|
| **Listado** (`expenses-list.tsx`, tabla cruda con `TABLE_HEAD_ROW`/`TABLE_ROW_HOVER`) | Buscador con debounce, estado, estado de pago, categoría y rango de fechas del negocio; paginado; los anulados tachados. | El resumen del filtro (`expenses-summary-bar.tsx`) va en SU consulta: no cambia al paginar y no cuenta anulados. |
| **Ficha** (`expense-detail.tsx`) | Todos los datos; «Marcar como pagado» (método, cuenta y —con efectivo— la caja de origen con el turno propio preseleccionado) y «Anular» con motivo. | Pagar es entero y una vez; sin `expenses:cancel` no hay «Anular»; un gasto ligado a un turno cerrado no se anula (409, libro cerrado). «Editar» abre el formulario en su lugar. |
| **Formulario** (`expense-form.tsx`, skill `sellpoint-forms`) | Fecha (`DateField`), categoría, proveedor (`SupplierPicker`) o beneficiario (excluyentes), monto y descuento (`MoneyField`), impuesto (`TaxGroupSelect`), pago («Pendiente» ⇒ vencimiento; método ⇒ cuenta con `<datalist>`; «Efectivo» ⇒ caja de origen), referencia, descripción y notas. | Al editar el pago no se toca (se paga desde la ficha); pagado ⇒ monto, descuento e impuesto deshabilitados. |
| **Categorías** (`/expenses/categories`) | Tres pestañas (F10-CASHREASON-02, F10-CASHCAT), todas con la columna «Desde la caja»: «De gastos» (abre aquí; las 18 de fábrica más las propias, con la casilla «Se puede pagar desde la caja», desmarcada al crear), «De entradas de efectivo» (4 de fábrica: «Fondo para cambio», «De la caja fuerte», «Aportación del dueño» y «Otro»; al crear, sugerencias de nombre de `lib/expenses/suggested-cash-in-categories.ts`) y «De retiros de efectivo» (4 de fábrica: «A la caja fuerte», «Depósito al banco», «Retiro del dueño» y «Otro»). En entrada y retiro, la casilla «Se puede usar desde la caja», marcada al crear, con «Tu cajero solo ve las que tienen esta marca.». Con la casilla marcada (en las tres), el grupo «Quién lo ve en la caja»: «Todos los roles» (por omisión) o «Solo estos roles», con una casilla por rol (`GET /expenses/categories/roles`) y «Elige al menos un rol.». Columna «Quién lo ve»: «Todos los roles», los nombres, «Ningún rol» o «—». En entrada y retiro, la casilla «Afecta la utilidad» (apagada al crear; deshabilitada en un traslado sembrado con «Un traslado nunca cuenta en la utilidad.») y la columna «Afecta la utilidad» en las tres pestañas («Sí» fijo en «De gastos»). Formulario inline. | Desactivar la esconde del selector; borrar una en uso rebota (409). La clase se elige al crear y no cambia. El formulario y los filtros de gastos piden `kind=expense`: una de entrada nunca se ofrece para un gasto. |
| **Cierre de turno** (`close-session.tsx`) | Renglón «Gastos en efectivo −X (n)» y «Efectivo esperado»; la diferencia se calcula contra el esperado. Desde F10-CASHMOV-05, antes de los gastos van «Entradas de efectivo +X» y «Retiros de efectivo −X», solo si valen algo (§ 9.4). | La columna «Efectivo» sigue siendo ventas: la resta es un renglón aparte. El reporte de cierres y su XLSX ganan la columna. Un retiro (caja fuerte, banco, dueño) NO es un gasto: se registra con «Efectivo» en la barra del turno y no toca la utilidad. |
| **Dashboard** (`kpi-row.tsx`) | Tarjeta «Utilidad neta del mes» = bruta − gastos activos del mes en el alcance + otros ingresos − otros egresos (entradas y retiros marcados «Afecta la utilidad», F10-CASHCAT bloque 4), con el renglón «Incluye +$X de otros ingresos y −$Y de otros egresos» (o una sola parte) cuando los hay. Desde F10-KPI-08 lleva el punto de equilibrio: la barra «N% de tus gastos cubiertos» y el renglón «Te falta vender $X» o, ya cubiertos, «Gastos cubiertos desde el día N». | Solo con el módulo; `null` (sin datos de costo) nunca es cero. Sin gastos registrados ni retiros marcados, la tarjeta queda sin barra. |

## 15. Compras

> F9-PURCH (2026-09-10). Módulo incluido desde **Pro**. Una compra es la factura del proveedor capturada tal como llegó; la mercancía entra después, por una entrada de inventario que nace de ella. **Decisión de Carlos:** si el total que dice el papel no cuadra con la suma de las líneas, la pantalla avisa y la compra se confirma igual.

```
┌─────────────────────────────────────────────────────────────────────┐
│ Compras                                              [Nueva compra] │
│ Folio [COM-…]  Estado [Todas▾]  Proveedor [ … ▾]                    │
│ Desde [        ]  Hasta [        ]                                   │
│ 2 compras   Total del rango: $2,320.00   1 no cuadra con la factura  │
│ ┌────────────┬──────────┬───────────────┬─────────┬───────┬────────┐│
│ │ Folio      │ Fecha    │ Proveedor     │ Factura │ Total │ Estado ││
│ │ COM-000002 │ 11/09/26 │ Distr. Norte  │ A-4472  │ 1,200 │Borrador││ Ver
│ │            │          │ ⚠ No cuadra con la factura: $40.00       ││
│ │ COM-000001 │ 11/09/26 │ Distr. Norte  │ A-4471  │ 1,160 │Confirm.││ Ver
│ └────────────┴──────────┴───────────────┴─────────┴───────┴────────┘│
└─────────────────────────────────────────────────────────────────────┘

┌─ Compra COM-000001 ────────────────────── [Imprimir] [Ingresar al inventario] ┐
│ ┌ Proveedor ─────────────────────────────────────────────────────────────┐ │
│ │ Proveedor [Distribuidora Norte ▾]     Entra a  Central                 │ │
│ │ Fecha de la factura [11/09/2026]      Fecha de recepción [          ]   │ │
│ │ Factura del proveedor [A-4471]        Los costos [NO incluyen impuesto▾]│ │
│ │ Total que dice la factura [1,160.00]  Notas [                        ]  │ │
│ └────────────────────────────────────────────────────────────────────────┘ │
│ Productos de la factura                                 [Guardar líneas]   │
│ │ Guantes de nitrilo │ Caja ×12 │ 2 │ 500.00 │ 0 │ Lote │ Cad. │ 1,000.00 │ │
│ Cargos adicionales (flete, maniobras)                    [Guardar cargos]  │
│                                             Subtotal        1,000.00       │
│                                             IVA 16% (16%)     160.00       │
│                                             Total          1,160.00        │
│                                             Declarado      1,160.00        │
└────────────────────────────────────────────────────────────────────────────┘
```

| Pieza | Qué hace | Regla |
|---|---|---|
| **Listado** (`purchase-list.tsx`, tabla cruda con `TABLE_HEAD_ROW`/`TABLE_ROW_HOVER`) | Folio con debounce, chips de estado, proveedor y rango sobre la fecha DEL PAPEL; paginado; bandera de descuadre por fila. | El resumen es del **rango filtrado**, no de la página, y excluye anuladas; el descuadre solo se pinta cuando hay. |
| **Nueva compra** (`/purchases/new`) | Proveedor y fecha de la factura; crea el borrador y entra a su ficha. | El folio `COM-…` se acuña al crear el borrador; confirmar no vuelve a pedir folio. |
| **Cabecera** (`purchase-detail.tsx`, `<Card>` con rejilla) | Proveedor, almacén, fechas (`DateField` con tope en el hoy del negocio: ni la factura ni la recepción son de mañana), factura, modo de impuesto, total declarado (`MoneyField`) y notas, con autoguardado a 400 ms. | En una compra **confirmada** solo siguen vivos recepción, factura y notas: lo demás se selló y su papel se imprimió. |
| **Líneas** (`purchase-lines-table.tsx`) | Buscador de producto, presentación, cantidad, costo y descuento (`MoneyInput`), lote y caducidad. Se guardan **en bloque**. | Cada guardado recompone los impuestos de la compra, por eso no hay autoguardado por celda. Lote y caducidad **solo aparecen si el producto se controla por lote** (si no, la entrada rechazaría el lote); el código va a MAYÚSCULAS al teclear y, si el lote ya existe en el **registro** (tenga o no existencias), su caducidad se pone sola y otra distinta rebota — las mismas reglas que Entradas, que ahora también leen el registro y no el stock. Un producto con control y sin lote avisa y **no** bloquea: la entrada lo exigirá. |
| **Cargos** (`purchase-charges.tsx`) | Flete, maniobras, seguro: concepto e importe, en bloque. | Suman al total de la factura y **no** cambian el costo de los productos (landed cost pospuesto). |
| **Totales** | Subtotal, descuento, impuesto por componente, cargos, total y lo declarado. | El descuadre va en `role="alert"` y **no** deshabilita «Confirmar compra». |
| **Acciones** | «Confirmar compra» y «Anular compra» (motivo obligatorio) con `ConfirmDialog`, «Imprimir» el PDF, «Ingresar al inventario». | «Ingresar al inventario» solo sobre una confirmada y con `purchases:manage` **y** `inventory:movement`; si la entrada ya existe dice «Continuar ENT-…», y si ya se confirmó deja constancia en vez de botón. |
| **La entrada que nace** (`document-header-form.tsx`) | Aviso «Esta entrada nació de la compra COM-…» con el motivo bloqueado. | El motivo y el almacén los fija la compra (el API responde 409 `inventory.source_header_locked`); el lote, la caducidad y la ubicación se completan ahí antes de confirmar. |

## 16. Órdenes de compra

> F9-PO (2026-09-11). **Ajuste del negocio**, no plan: se enciende en Mi perfil («Usar órdenes de compra») y solo tiene sentido con el módulo Compras. Apagado, nada cambia (la compra es la factura); encendido, aparece «Órdenes de compra» en el grupo Compras y la compra puede nacer de lo recibido. **Decisión de Carlos:** la recepción es el papel del andén y NO mueve existencias — la mercancía entra por la entrada de la compra que se registra sobre lo recibido, como siempre.
>
> **Ajustes de la prueba en producción (Carlos, 2026-09-12; 1.0.1):** el listado ordena por fecha y folio desc, gana la columna «Recibido» (% de lo pedido, con su barra) y el estado de vista «Facturada» (todo lo recibido ya tiene compra; una compra anulada la devuelve a «Recibida»); en Compras, el estado de vista «En inventario» (la entrada ya se confirmó) y el filtro «Confirmada» pasa a ser «aún sin ingresar». Al agregar un producto a la orden o a la compra se precarga el último costo pagado a ESE proveedor (misma presentación y misma base) y se dice de qué compra viene. Emitir la orden, confirmar la recepción y confirmar la compra muestran el aviso verde que se trae a la vista; anular, el rojo. Confirmar la recepción guarda antes las líneas tecleadas (el lote viajaba vacío a la compra). Los rebotes de recibir de más dicen «Línea N: …». «Cerrar corta» → «Cerrar con faltante».

```
┌ Órdenes de compra ──────────────────────────────── [Nueva orden] ┐
│ Folio [OCO-…]  Estado [Con pendiente ▾]  Proveedor [ … ▾]  Desde/Hasta │
│ 3 órdenes   Total esperado del rango: $41,760.00   2 esperan mercancía │
│ │ OCO-000002 │ 10/09 │ 05/09 (Vencida) │ Distr. Norte │ 13,920 │ Emitida │ Ver
│ │ OCO-000001 │ 10/09 │ 25/09           │ Distr. Norte │ 13,920 │ Parcial │ Ver
└───────────────────────────────────────────────────────────────────┘

┌ Orden OCO-000001  [Parcialmente recibida] ── [Imprimir] [Registrar recepción] [Registrar compra de lo recibido] [Cerrar orden] ┐
│ ┌ Proveedor ── Entregar en: Central ── Fecha del pedido ── Entrega esperada (sin tope) ── Referencia ── Condiciones ── Notas ┐ │
│ Productos del pedido                                                                                                         │
│ │ Guantes de nitrilo │ Caja ×12 │ 100 │ 120.00 │ — │ 13,920.00 │ 60 de 100 ▓▓▓▓▓▓░░░░ │ [Cerrar corta] │                    │
│ Recepciones: RCP-000001 · 11/09 · REM-889 · Confirmada · Sin factura      Compras de esta orden: —                          │
└──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

| Pieza | Qué hace | Regla |
|---|---|---|
| **Listado** (`purchase-order-list.tsx`, tabla cruda con `TABLE_HEAD_ROW`/`TABLE_ROW_HOVER`) | Folio con debounce, chips de estado más dos VISTAS («Con pendiente», «Recibidas sin factura»), proveedor, rango sobre la fecha del pedido, resumen del rango. | La fecha esperada va en rojo con «(Vencida)» solo si ya pasó Y la orden sigue esperando; cerrada o recibida no está vencida. |
| **Enlace del menú** (`nav.ts` con `when`) | «Órdenes de compra» en el grupo Compras. | Existe solo con módulo + permiso + **el ajuste encendido** (`useModuleNav` aplica el predicado); la pantalla sigue accesible por URL — leer nunca se apaga. |
| **Nueva orden** (`/purchase-orders/new`) | Proveedor, fecha del pedido (tope hoy) y fecha esperada. | La fecha esperada es la ÚNICA sin tope: es la promesa del proveedor. |
| **Cabecera** (`purchase-order-detail.tsx`, `<Card>`) | Autoguardado ACUMULADO con `useAutosave` (un PATCH por pausa, extraído de la compra). | En borrador se edita todo; emitida, solo fecha esperada, referencia, condiciones y notas; cerrada o anulada, nada. |
| **Líneas** (`purchase-order-lines-table.tsx`) | En borrador: buscador (`ProductSearch`, compartido con la compra), presentación, cantidad, costo acordado, descuento, en bloque. Emitida: «60 de 100» con barra de progreso y «Cerrar corta» por línea con pendiente. | Sin lote ni caducidad: eso es de la recepción. Comparte con la compra el buscador y nada más: las dos tablas dicen cosas distintas. |
| **Acciones** | «Emitir orden» (exige costo acordado), «Cerrar orden» (dice cuántas líneas quedan cortas), «Anular» (solo borrador o emitida sin mercancía), «Imprimir». | «Registrar recepción» solo con pendiente; «Registrar compra de lo recibido» solo con recepciones confirmadas sin factura: abre un selector con esas recepciones marcadas, crea la compra y navega a ella. |
| **Recepción** (`purchase-receipt-detail.tsx`) | Nace prellenada con lo pendiente; fecha (tope hoy), remisión / *packing slip*, notas; por línea pedido, recibido antes, pendiente, «Llegó», lote y caducidad con `LotCells` (las MISMAS celdas de la compra). | Confirmar suma a la orden y avisa que la mercancía entra al inventario con la compra y su entrada; el 422 por recibir de más se pinta junto a la tabla; facturada no se anula. |
| **La compra que nace** (`purchase-detail.tsx`) | «Nació de la orden OCO-… · Recepciones RCP-…» con enlaces; por línea «Acordado: $120.00 · +$5.00» en ámbar si difiere; aviso en `role="alert"` si factura más de lo recibido. | Las variaciones **avisan y no bloquean**: Confirmar sigue habilitado. |

## 17. Backoffice — el sitio público

> F11-SITE-LEAD-08 y 09 (2026-09-18). Dos pantallas de SOLO LECTURA del grupo «Backoffice» del menú, visibles para quien administra la plataforma (mismo candado que Negocios y Cobros). Muestran lo que llega desde `sellpointy.com`: quién escribió y qué tanto convence la página. **Se prueban en el sandbox**, donde la cuenta de pruebas es administradora de plataforma.

### 17.1 Prospectos del sitio — `/admin/site/leads`

Es la red para el día que un correo de aviso no llegue: el prospecto se GUARDA primero y se avisa después, así que aquí está siempre.

```
┌ Prospectos del sitio ──────────────────────── Desde [ ] Hasta [ ] [Limpiar] ┐
│ Fecha        Nombre                Correo              País  Plan   Giro       Aviso        │
│ 19 sep 05:07 Ana Torres            ana@ejemplo.com     MX    Pro    Farmacias  [Avisado]    │
│              Tengo dos sucursales…                                                         │
│ 18 sep 21:40 Luis Pérez            luis@ejemplo.com    CA    Todavía no sé  —  [Sin avisar] │
└──────────────────────────────────────────────────────────── ‹ 1 de 3 › ┘
```

| Elemento | Comportamiento |
|---|---|
| **Aviso** | `Badge` verde «Avisado» o **ámbar «Sin avisar»** — este último es el que tiene que saltar a la vista: el correo a `BILLING_ADMIN_EMAILS` falló y a esa persona nadie le ha escrito |
| Correo | Enlace `mailto:` |
| Mensaje | Completo, debajo del nombre y atenuado |
| Plan | Basic · Pro · Plus · «Algo a la medida» · «Todavía no sé» |
| Filtro | Rango de fechas, opcional. Más nuevo primero, 20 por página |
| Vacío | «Todavía no hay prospectos en este rango.» |

No se edita ni se borra nada desde aquí. Los prospectos se borran solos a los 24 meses si no se volvieron clientes (lo promete el aviso de privacidad); correr ese barrido a mano es `POST /admin/site/leads/retention/run`, sin botón en pantalla.

### 17.2 Números del sitio — `/admin/site/metrics`

La medición es propia: sin cookies, sin IP y sin terceros, así que **no hay «visitantes únicos», solo conteos**. Para saber si el sitio vende, que es la pregunta, alcanza.

| Bloque | Qué dice |
|---|---|
| Filtros | Rango de fechas (por omisión, los últimos 30 días) y mercado: Todos · México · Estados Unidos · Canadá |
| **De cada 100 que abren el formulario, cuántos lo envían** | La tasa que importa. Si nadie lo ha abierto, lo dice con una frase — nunca «0 %» |
| Eventos | Clic en «Empieza gratis» · Abrió el formulario · Envió el formulario · Cambió de país o idioma · Abrió la comparativa de planes |
| Por mercado | Los mismos conteos, repartidos en mx / us / ca |
| De dónde llegan los que convierten | Los diez DOMINIOS de origen (`google.com`, nunca la dirección completa) con más formularios enviados y clics en «Empieza gratis» |

Cómo leerlo: muchos «Cambió de país o idioma» = la sugerencia automática está adivinando mal · muchos «Abrió la comparativa» = las tarjetas resumidas no alcanzan · muchas aperturas y pocos envíos = el formulario estorba.

## 18. Backoffice — Negocios (`/admin/tenants`)

> F9-ADMIN-06..11: la lista de negocios del grupo «Backoffice» abre el expediente de cada
> uno (Resumen, Usuarios, Plan y módulos, Panel, Reportes). Mismo candado que Cobros:
> quien administra la plataforma.

**Sin passkey no abre (F10-PASSKEY-04, 2026-12-22).** Las cinco pantallas del backoffice
(Negocios, su expediente, Cobros, Prospectos y Números del sitio) muestran la tarjeta
«Registra una passkey para abrir el backoffice», con el botón «Ir a «Mi perfil»», cuando el
API responde 403 `billing.passkey_required`: quien pregunta sí administra la plataforma,
pero entró solo con su contraseña. Al registrarla, el backoffice abre sin volver a entrar.

**El tipo de negocio (F10-BIZTYPE-04, 2026-11-28).** La lista lleva la columna **Tipo de
negocio** (la etiqueta del tipo o «Sin tipo») y, junto al buscador, el filtro **Tipo de
negocio**: «Todos», «Sin tipo» y los trece tipos. Filtra en memoria, como el buscador; el
API ofrece el mismo filtro (`GET /admin/billing/tenants?businessType=<código>`, con `none`
para «sin tipo», que también junta a los que guardan un código que ya no existe). El
**Resumen** del expediente dice el tipo en la tarjeta del plan, encima de los módulos
activos: sirve para saber a quién ofrecerle un módulo.

**Las mesas de un negocio en particular (F9-RESTO-34, 2026-11-28).** En **Plan y
módulos**, la fila **Restaurante** de un negocio que tiene el módulo (por su plan o
pactado) gana la casilla **Encendido para este negocio**: tocarla abre el diálogo del
motivo (3 a 500 caracteres, como desactivar un negocio) y «Encender» / «Apagar» manda
`PATCH /admin/billing/tenants/:tenantId/modules/restaurant/switch { on, reason }`
(responde `{ usesRestaurant }`). El rechazo se lee dentro del diálogo: el 409
`billing.module_not_enabled` (sin el módulo) con un texto propio del web para el
administrador, «Este negocio no tiene el módulo Restaurante: no viene en su plan ni lo
tiene pactado. Páctalo primero en esta misma fila.» (`restaurant.admin.moduleNotEnabled`;
el del API está escrito para el dueño), y cualquier otro con su mensaje. No mira el tipo de negocio; si el tipo no tiene el rasgo
`tableService`, la fila avisa «Su tipo de negocio no ofrece mesas en Mi perfil; puedes
encenderlas aquí». El estado sale de `TenantOverview.tenant.usesRestaurant`.

**Los modelos con tallas y colores de un negocio en particular (F10-VARIANT-08,
2026-12-06).** El mismo molde, en la fila **Modelos con tallas y colores**: con el módulo
(por su plan o pactado), **Encendido para este negocio** abre el diálogo del motivo y manda
`PATCH /admin/billing/tenants/:tenantId/modules/variants/switch { on, reason }` (responde
`{ usesVariants }`; el rastro queda como `tenant.variants_switch`). El 409
`billing.module_not_enabled` se lee «Este negocio no tiene el módulo Modelos con tallas y
colores: no viene en su plan ni lo tiene pactado. Páctalo primero en esta misma fila.»
(`common.billing.admin.tenants.plan.variantsSwitch.moduleNotEnabled`). Si el tipo no tiene
el rasgo `sellsVariants`, la fila avisa «Su tipo de negocio no ofrece modelos con tallas y
colores en Mi perfil; puedes encenderlos aquí». Pactar `variants` a un Basic o un Pro lo
deja encendido en la misma transacción. El estado sale de
`TenantOverview.tenant.usesVariants`.

## 19. Restaurante — mesas y cuentas

> F9-RESTO (2026-11-28). Módulo DE PLAN (Plus) que nace APAGADO: se enciende en Mi perfil
> («Usar mesas y cuentas»). Sin el módulo, o con el interruptor apagado, el grupo
> «Restaurante» no sale en el menú y las cuatro rutas muestran `RestaurantGate` (no
> redirige, no llama al API: sin el módulo todo es 402 y abriría la vitrina de planes).
> Las pantallas se revisan a 390, 820 y 1440 px: las usa un mesero con celular o tableta.

### 19.1 Mesas, el salón — `/restaurant/tables` (`restaurant:read`)

```
┌ Mesas ─────────────────────────────┐   390 px: dos columnas; 820: tres; 1440: cinco
│ Sucursal [Sucursal Centro ▾]       │
│ Libres 4  Ocupadas 1  Por cobrar 1 │
│ ┌ Mesa 1  [Libre] ┐┌ Mesa 2 [Ocupada] ┐
│ │ Para 4 personas ││ CTA-000002       │
│ │                 ││ 3 personas · 25 min │
│ │                 ││ $195.00          │
│ └─────────────────┘└ Total estimado ──┘
└────────────────────────────────────┘
┌ Abrir la cuenta de Mesa 1 ─────────┐
│ ¿Cuántas personas son?  [1][2][3][4] │
│ Personas [  ]  Si son más, escríbelo │
│ [Abrir cuenta] [Cancelar]          │
└────────────────────────────────────┘
```

| Pieza | Qué hace | Regla |
|---|---|---|
| **Tarjetas** (`tables-floor.tsx`) | Una por mesa ACTIVA, con borde y `Badge` del estado: libre (verde), ocupada (ámbar), por cobrar (rojo). La ocupada dice folio, personas, tiempo («25 min», «1 h 05 min») y el total ESTIMADO. | Se refresca cada 10 s (`FLOOR_REFRESH_MS`); el tiempo avanza solo cada 30 s sin pedir nada. |
| **Sucursal** | `WarehouseSelect` con `source`: la lista del inventario si hay `warehouses:read`; si no (el Cajero y el Mesero), la del restaurante (`GET /restaurant/warehouses`, con `restaurant:read`). | La asignada del usuario, o la única, llega elegida. |
| **Abrir una mesa** (`Dialog` con `GuestsForm`, el mismo molde de «Cambiar las personas») | Botones del 1 a los lugares de la mesa (hasta 8): un toque abre. «Personas» para escribir de 1 a 30. | `POST /restaurant/orders {tableId, guests}` y entra a `/restaurant/orders/$orderId`. 409 `restaurant.table_busy` con `orderId` → entra a esa cuenta; otro rechazo, su mensaje dentro del diálogo. |
| **Mesa ocupada** | Enlace a su cuenta. | Sin `restaurant:attend` la libre no se toca; la ocupada sí se consulta. |
| **Mesa unida** (F9-RESTO-36, `joinedTo`) | Con el `state` de la cuenta principal (ocupada o por cobrar), dice «Unida a Mesa 2» y el folio; ni personas, ni tiempo, ni total (son de la principal: no se cuentan dos veces). | Enlace a `/restaurant/orders/<joinedTo.orderId>`, también sin `restaurant:attend`. Cuenta como ocupada (o por cobrar) en el resumen. |

### 19.2 Configurar mesas — `/restaurant/setup` (`restaurant:manage`)

```
┌ Configurar mesas ─────────────────────────────────────────────────┐
│ Sucursal [Sucursal Centro ▾]                                       │
│ [Agregar mesa] [Crear varias mesas]                                │
│ ┌ Crear varias mesas ─────────────────────────────────────────┐   │
│ │ Cuántas [12]        Nombre antes del número [Mesa]           │   │
│ │ Desde el número [1] Comensales de cada una [4]               │   │
│ │ Se crean de Mesa 1 a Mesa 12. Las que ya existan se saltan.  │   │
│ │ [Crear mesas] [Cancelar]                                     │   │
│ └──────────────────────────────────────────────────────────────┘   │
│ │ Mesa   │ Comensales │ Estado            │ Acciones                │
│ │ Mesa 1 │          4 │ Activa            │ Editar Desactivar Eliminar │
│ │ Mesa 2 │          4 │ Activa · Ocupada  │ Editar Desactivar Eliminar │
└────────────────────────────────────────────────────────────────────┘
```

| Pieza | Qué hace | Regla |
|---|---|---|
| **Tabla** (`tables-setup-screen.tsx`, componente `Table`) | Las mesas de la sucursal elegida, activas e inactivas, en el orden del salón. | «Ocupada» o «Por cobrar» junto al estado: una mesa así no se desactiva ni se elimina (409 `restaurant.table_occupied`, su mensaje tal cual). |
| **Agregar / Editar** (`<Card>`) | Nombre (hasta 40) y comensales (1 a 30). | Editar manda solo lo que cambió; el nombre no se repite en la sucursal (409 del API). |
| **Crear varias mesas** (`<Card>`) | Cuántas, nombre antes del número, desde el número y comensales. | La vista previa sale de `bulkTableNames` (la misma función del API); el aviso dice cuántas se crearon y cuáles se saltaron por existir. Tope: 200 por sucursal. |
| **Eliminar** (`ConfirmDialog`) | Borra la mesa sin cuentas. | Con historial de cuentas, el API la desactiva (`outcome: "deactivated"`) y el aviso lo dice. |

### 19.3 La tarjeta «Restaurante» en Mi perfil (`restaurant-settings.tsx`)

| Pieza | Qué hace | Regla |
|---|---|---|
| **Cuándo existe** | `restaurantOffered(user, offered)` (`lib/restaurant/offer.ts`): el módulo en el plan (o pactado) Y (el tipo tiene el rasgo `tableService` O las mesas ya están encendidas O `offered` de `GET /restaurant/settings`); además `restaurant:read` o `tenants:manage`. | F9-RESTO-34: `offered` suma «ya tiene mesas dadas de alta», así que la ferretería a la que el backoffice se las encendió no pierde la tarjeta si las apaga. Solo se pide cuando la regla del negocio (`offeredByRule`) no la ofrece, con el módulo (sin él, 402) y con `restaurant:read`; mientras carga o si el campo no viene, vale la regla. Cambiar el tipo a uno sin mesas no apaga nada: encendida, la tarjeta sigue. |
| **Usar mesas y cuentas** | Interruptor que se guarda al tocarlo: `PATCH /tenants/me { usesRestaurant }`. | Si el API lo rechaza, regresa y se dice por qué. Apagarlo no borra mesas ni cuentas. |
| **Canal de las ventas en mesa** y **Llevar la cuenta por persona** | Solo con el interruptor encendido; el canal sale de los ACTIVOS (`useActiveSaleChannels`). | «Guardar» manda solo lo que cambió (`PUT /restaurant/settings`). Un canal elegido que luego se desactivó se nombra «Un canal desactivado». |
| **El Cajero** | La ve (tiene `restaurant:read`) sin poder cambiarla. | Sin `tenants:manage`, todo deshabilitado y sin «Guardar». |

### 19.4 «Atiendo a mis clientes en mesas» en el asistente (`step-business.tsx`)

Con un tipo de negocio que tiene el rasgo `tableService` (hoy «Restaurante, bar o fonda» y
«Cafetería») y el módulo en el plan (la prueba gratis lo trae), el paso 1 muestra la casilla,
MARCADA al aparecer, justo debajo del tipo. «Continuar» manda `usesRestaurant` en el mismo
`PATCH /tenants/me`; sin la casilla (otro tipo, o sin el módulo) viaja `false`. Quien vuelve
al paso 1 con un tipo de mesas encuentra lo que guardó.

### 19.5 La cuenta de una mesa — `/restaurant/orders/$orderId` (`restaurant:read`)

```
┌ Volver a Mesas ────────────────────┐   390 px: todo en una columna, «Pedir» abajo;
│ Mesa 3 + Mesa 1                    │   1440: la cuenta a la izquierda y «Pedir» a la derecha
│ CTA-000001 · 3 personas Cambiar · Abierta a las 13:05
│ [Cambiar de mesa] [Unir mesa] [Cancelar la mesa]
│ Mesas unidas [Mesa 1  Separar]     │
│ Cuentas por cobrar                 │
│ │ Cuenta 1 de 2 · Ana   $100.00 [Por cobrar] │
│ │ COT-000101 [Imprimir cuenta][Cobrar][Rehacer] │
│ Persona 1                  $100.00 │
│ │ 1 × Molletes con queso — Pieza $65.00 │
│ │ Corregir  Anular                 │
│ │ 1 × Café con leche — Pieza     $35.00 │
│ Para compartir              $14.00 │
│ │ 1 × Agua natural 1 L — Pieza   $14.00 │
│ Total estimado             $244.00 │
│ Con los precios de hoy. Lo que se cobra es lo que diga el ticket de la caja.
│ [Pedir la cuenta]                  │
│ ┌ Pedir ─────────────────────────┐ │
│ │ ¿Para quién? [Persona 1][Persona 2][Persona 3][Para compartir]
│ │ Buscar producto o servicio [   ] │
│ │ ┌ Café con leche      [Quitar] ┐ │
│ │ │ Cantidad [−][1][+]  Para quién [Persona 2 ▾] │
│ │ │ Nota para la cocina [Con canela] │
│ │ └──────────────────────────────┘ │
│ │ [Agregar a la cuenta]            │
│ └────────────────────────────────┘ │
└────────────────────────────────────┘
```

| Pieza | Qué hace | Regla |
|---|---|---|
| **Encabezado** (`order-screen.tsx`) | El nombre de la mesa (`h1`; con mesas unidas, todas: «Mesa 3 + Mesa 1», `orderTablesLabel` de `lib/restaurant/tables-label.ts`), el folio de la cuenta, cuántas personas y la hora de apertura (`formatBusinessTime`). Junto a las personas, «Cambiar» (`order-guests.tsx`, F9-RESTO-35; nombre accesible «Cambiar las personas»): un `Dialog` con el molde de abrir una mesa (`GuestsForm`): del 1 al 8 con un toque, o «Personas» tecleado de 1 a 30, y «Guardar». Manda `PATCH /restaurant/orders/:id/guests { guests }`; tocar las mismas que ya son solo cierra. Los lugares de la mesa son referencia: no limitan. | Cerrada o cancelada, su `Badge`; cancelada, también su motivo, y la cuenta se ve en SOLO LECTURA (sin «Pedir», «Corregir», «Cambiar de mesa» ni «Pedir la cuenta»). El enlace de arriba es «Volver a Mesas» con la cuenta abierta y «Volver a Cuentas» (`/restaurant/orders`) si ya no (F9-RESTO-28). Se vuelve a pedir cada 10 s (`FLOOR_REFRESH_MS`): otro mesero pudo pedir, o la caja cobrar. «Cambiar» solo con la cuenta abierta y `restaurant:attend`; el 422 `restaurant.guests_below_seats` (alguien con cosas pedidas se quedaría fuera) se ve dentro del diálogo con su mensaje. Al subir, «¿Para quién?» ya ofrece a la persona nueva (sale de `order.guests` del detalle que responde). |
| **Renglones** | Agrupados como los manda el API (`seats`): «Persona 1», «Persona 2»… y «Para compartir» al final, cada grupo con su estimado. Cada renglón: cantidad × descripción, nota, lo que suma y su estado («Por cobrar», «Cobrado», «Anulado» tachado con su motivo). | Sin «Llevar la cuenta por persona» y sin renglones con persona, una sola lista sin títulos. `stockShort` en un pendiente → `Badge` «Ya no alcanza». |
| **Total estimado** | `estimatedTotal` con la leyenda; en un negocio que cobra el impuesto aparte (`taxMode: "excluded"`), también los impuestos estimados. | Es un estimado con los precios de hoy: lo cobrado lo dice la caja (invariante 4). Cerrada o cancelada, dice «Total cobrado» (la suma de sus cuentas a pagar `charged`), sin impuestos estimados ni leyenda (QA, 2026-11-28). |
| **Corregir / Anular** (`order-line.tsx`) | Bajo cada renglón PENDIENTE (cuenta abierta y `restaurant:attend`). «Corregir» abre en el renglón cantidad (−/+), «Para quién» y nota; «Guardar» manda SOLO lo que cambió (`PATCH …/lines/:lineId`; nota vacía = `null`). «Anular» es un `ConfirmDialog` con «Motivo» obligatorio (`POST …/lines/:lineId/void`). | Lo «Por cobrar», lo «Cobrado» y lo «Anulado» no ofrecen nada (invariante 5). Un 409 (`line_in_pending_check`, `line_already_charged`…) se ve en el renglón con su mensaje y el formulario sigue abierto. |
| **Cambiar de mesa / Cancelar la mesa** (`order-actions.tsx`) | «Cambiar de mesa» abre un `Dialog` con las mesas LIBRES y activas de la sucursal de la cuenta (`GET /restaurant/tables?warehouseId=&active=true`, sin la suya); tocar una manda `POST …/move` y avisa «La cuenta pasó a …». «Cancelar la mesa» (antes «Cancelar cuenta», F10-RESTO-CUENTAS) es un `ConfirmDialog` con «Motivo» obligatorio (`POST …/cancel`); con alguna cuenta cobrada sale deshabilitado con «Ya se cobró parte de la mesa: cancela las cuentas por cobrar una por una.». | 409 `table_busy` u `order_has_charges`: su mensaje dentro del diálogo. Cancelada, la cuenta queda con su `Badge`, su motivo y sin acciones. |
| **Unir mesa / Separar** (`order-actions.tsx`, F9-RESTO-36) | «Unir mesa» abre un `Dialog` con las mesas de la sucursal de la cuenta (`GET /restaurant/tables?warehouseId=&active=true`, y además filtradas por `warehouseId` en el web: `joinableTables`): las LIBRES («Libre · Para 4 personas») y las OCUPADAS cuya cuenta todavía no pidió la cuenta (`state: "occupied"`; folio, personas y «Su cuenta se suma a esta»). Fuera: la suya, las que ya están por cobrar y las que tienen `joinedTo` (unidas a esta o a otra cuenta). Tocar una pide confirmar («… queda ocupada por esta cuenta…» o «La cuenta CTA-… de … se suma a esta…»), con «Unir mesa» y «Elegir otra». «Mesas unidas»: cada una con «Separar» (`ConfirmDialog`: «Separar Mesa 1», «Separar mesa» / «No separar»). | `POST /restaurant/orders/:id/join { tableId }` y `DELETE /restaurant/orders/:id/join/:tableId`, los dos responden el detalle. 409 (`table_joined`, `join_has_checks`) o 422 (`table_other_warehouse`, `table_already_joined`, `too_many_guests`…): su mensaje dentro del diálogo o de la confirmación. Avisos: «Mesa 1 se unió a esta cuenta.», «La cuenta CTA-… de Mesa 2 se sumó a esta.» y «Mesa 1 quedó libre.». Solo con la cuenta abierta y `restaurant:attend`. |
| **Pedir la cuenta** (`split-dialog.tsx`, `Dialog`) | Bajo el total, con renglones pendientes. Tres formas: «Una sola cuenta» (`{ mode: "single" }`), «Una por persona» (solo si algo pendiente va a nombre de una persona; con algo para compartir, «Lo compartido se cobra a…» entre las personas con pendientes → `sharedToSeat`) y «Armar las cuentas» (cada renglón «Va en» una cuenta, «Nombre de la cuenta N» opcional, «Agregar cuenta» hasta 12; las cuentas sin renglones no viajan). | `POST /restaurant/orders/:id/checks`. «Armar» no deja confirmar mientras `findCustomSplitProblem` diga `unassigned_lines` («Queda 1 renglón sin cuenta…»). Al terminar: «Lista para cobrar en caja con el folio …» (o «Listas … con los folios … y …») con los folios nuevos. Un 4xx, su mensaje dentro del diálogo. |
| **Cuentas por cobrar** (`order-checks.tsx`) | Las cuentas a pagar vivas (las canceladas, rehechas, no se listan): «Cuenta N de M» (M = el número más alto entre las vivas, como el papel; con una sola, «Cuenta»), su nombre, folio, total y `Badge` («Por cobrar» / «Cobrada»). | Solo las pendientes: «Imprimir cuenta» (`GET /restaurant/checks/:id/ticket?width=` → `imprimirPdf`, F9-RESTO-17; `restaurant:attend`), «Cobrar» (`posFolioLink(folio, { charge, back, backLabel })` → `/pos?folio=…&charge=true&back=/restaurant/orders/<id>&backLabel=<mesa>`: cobro directo y «Volver a Mesa 2»; solo con `pos:sell`) y «Rehacer» (`DELETE …/checks/:checkId`, `restaurant:attend`); el 409 `check_already_charged`, en la fila. El enlace de «Cobrar» manda además `backNote` («Cuenta 2 de 4 · Ana») con más de una cuenta viva. Desde F10-RESTO-CUENTAS: «Cancelar» en una pendiente (confirmación «Cancelar la Cuenta N de M» con «Motivo», `POST …/checks/:checkId/cancel`); en una cobrada, solo con `pos:cancel`, «Anular cobro» (`POST …/void-charge`) o, si su venta ya se anuló en el historial (`saleStatus: canceled`), «Volver a cobrar»: la cuenta regresa a «Por cobrar» con un folio nuevo. Una cobrada dice además «Venta VTA-…» («· anulada» si se anuló en el historial) y, con `pos:view` o `pos:sell`, «Reimprimir ticket de venta» (`PrintTicketButton` de la caja, `kind: sale`): el papel de la venta, distinto de «Imprimir cuenta». |
| **Pedir** (`order-round.tsx`, `<Card>`) | «¿Para quién?» (la persona de lo que se agrega; sin «por persona», no existe), el buscador de la caja (`useLookup` en la sucursal de la mesa, 300 ms de espera, solo productos y servicios) y la ronda: cantidad con «−» y «+», presentación (si hay más de una), «Para quién», «Nota para la cocina» (hasta 140) y «Quitar». | «Agregar a la cuenta» manda la ronda en UN `POST /restaurant/orders/:id/lines` (hasta 50 renglones). Un 4xx (p. ej. 422 `restaurant.not_enough_stock`, que nombra el componente) se muestra con su mensaje y la ronda se queda. Solo con la cuenta abierta, `restaurant:attend` y escritura del plan; buscar pide además `pos:sell`. |
| **El aviso verde** (`order-notice.tsx`) | «Agregamos N renglones…», «La cuenta pasó a …», los de unir y separar una mesa y «Lista para cobrar…», cada uno donde se hizo la acción. | Es UNO por cuenta (`OrderNoticeProvider`, con `key` por cuenta): lo que sale bien después lo reemplaza con el suyo, y corregir, anular, cambiar las personas, rehacer o cancelar lo quitan (QA, 2026-11-28: el «Agregamos…» seguía tras anular y el «Listas…» nombraba un folio rehecho). |

### 19.6 Cuentas, el historial — `/restaurant/orders` (`restaurant:read`)

```
┌ Cuentas ───────────────────────────────────────────────────────────────┐
│ Las cuentas de las mesas, de la más reciente a la más vieja: …         │
│ Sucursal [Sucursal Centro ▾]  Mesa [Todas ▾]  Estado [Todas ▾]  Desde [ ] Hasta [ ]
│ Folio       Abierta           Mesa    Comensales  Estado     Cobrado  Ventas
│ CTA-000003  28/11/2026 13:05  Mesa 3       3      [Abierta]   $0.00   —
│ CTA-000002  28/11/2026 12:10  Mesa 1       2      [Cerrada]  $64.00   VEN-000041 [Anulada]
│                                                          Anulado: $80.00  VEN-000042
│ [Ver más cuentas]                                                      │
└────────────────────────────────────────────────────────────────────────┘
```

| Pieza | Qué hace | Regla |
|---|---|---|
| **Filtros** (`orders-list.tsx`) | «Sucursal» (`WarehouseSelect` con `source` de `useRestaurantWarehouses`, la misma del salón), «Mesa» (las de esa sucursal, también las inactivas: «Terraza 1 (inactiva)»), «Estado» (Todas, Abiertas, Cerradas, Canceladas; abre en Todas) y «Desde/Hasta» (`DateRangeFilter`). | `GET /restaurant/orders?warehouseId=&status=&tableId=&from=&to=`: solo viaja lo que tiene valor; las fechas son días del calendario del negocio sobre la apertura. Cambiar de sucursal vuelve la mesa a «Todas». Sin sucursal elegida no se pide nada. |
| **Tabla** (componente `Table`) | Por cuenta: folio (enlace a `/restaurant/orders/$orderId`), «Abierta» (`formatBusinessDate` con hora), mesa, comensales, `Badge` del estado (ámbar abierta, verde cerrada, rojo cancelada), «Cobrado» (`chargedTotal`, solo ventas vigentes) y «Ventas» (los folios de `sales`). | Una venta `canceled` va tachada con `Badge` «Anulada», y bajo lo cobrado «Anulado: $…» (`canceledTotal`): una venta anulada no reabre la cuenta ni su cotización (F9-RESTO-18). Sin cuentas: «No hay cuentas con estos filtros.» |
| **Ver más cuentas** | Pide la página siguiente con el cursor del API (`nextCursor`, `useInfiniteQuery`) y suma sus filas. | Solo si hay `nextCursor`. Cambiar un filtro vuelve a empezar desde la más reciente (la clave de la consulta incluye los filtros). |

## 20. Modelos con tallas y colores (F10-VARIANT)

> El módulo `variants` viaja con el plan Plus y, «como las mesas», nace APAGADO:
> `tenants.uses_variants` viaja en el bloque del negocio como `usesVariants`. Encenderlo
> con `PATCH /tenants/me { usesVariants: true }` exige tener el módulo (402
> `billing.module_not_enabled` si no); apagarlo siempre se puede y no borra modelos ni
> productos. Todo pregunta por el rasgo `sellsVariants` (hoy «Ropa y calzado»,
> «Ferretería» y «Cosméticos y perfumería»), nunca por el código del tipo.

### 20.1 La tarjeta «Modelos con tallas y colores» en Mi perfil (`variants-settings.tsx`)

| Pieza | Qué hace | Regla |
|---|---|---|
| **Cuándo existe** | `variantsOffered(user)` (`lib/variants/offer.ts`): el módulo en el plan (o pactado) Y (el tipo tiene el rasgo `sellsVariants` O el módulo ya está encendido); además `tenants:manage`. | Cambiar el tipo a uno sin el rasgo no apaga nada: encendido, la tarjeta sigue. Si se apaga y el tipo no tiene el rasgo, la tarjeta se va (no hay un `offered` del API como el de las mesas). |
| **Usar modelos con tallas y colores** | Interruptor que se guarda al tocarlo: `PATCH /tenants/me { usesVariants }`. Hint: «Das de alta un modelo con todas sus tallas y colores de una vez; cada talla y color es un producto con su propio código y su propia existencia. Apagarlo no borra modelos ni productos.» | Si el API lo rechaza, regresa y se dice por qué. Con la suscripción en solo lectura se ve deshabilitado. |

### 20.2 «Usar modelos con tallas y colores» en el asistente (`step-business.tsx`)

Con un tipo de negocio que tiene el rasgo `sellsVariants` y el módulo en el plan (la prueba
gratis lo trae), el paso 1 muestra la casilla, MARCADA al aparecer, justo debajo del tipo
(si el tipo tuviera los dos rasgos, va después de la de las mesas). «Continuar» manda
`usesVariants` en el mismo `PATCH /tenants/me`; sin la casilla (otro tipo, o sin el módulo)
viaja `false`. Quien vuelve al paso 1 con un tipo con el rasgo encuentra lo que guardó.
La ayuda cambia con el tipo (2026-12-13, `usesVariantsHintKeys`): la ropa lee «un pantalón o
unos tenis, con todas sus tallas y colores»; la ferretería, «una pintura o una broca, con todos
sus colores y medidas»; los cosméticos, «un labial o un esmalte, con todos sus tonos». Un tipo
sin texto propio lee el general, sin ejemplos. El nombre de la casilla es el mismo para todos.

### 20.3 «Agregar modelo» — `/catalog/product-models/new` (`products:manage`)

Con el módulo encendido (el plan incluye `variants` Y `usesVariants`: `useVariantsEnabled()`
en `lib/product-models/hooks.ts`), el listado de Productos suma el botón «Agregar modelo».
La pantalla va detrás de `VariantsGate` (como `RestaurantGate`): sin el módulo dice «El plan
de tu negocio no incluye los modelos con tallas y colores.» y, apagado, «Tu negocio todavía
no usa modelos con tallas y colores. Quien administra el negocio los enciende en Mi perfil,
con «Usar modelos con tallas y colores».»; en los dos casos no pide nada al API.

```
┌ Agregar modelo ────────────────────────────────────────────────────────┐
│ Un modelo, como unos tenis, un tornillo o un labial, con todas sus …   │
│ Nombre del modelo [Tenis Runner      ]  Código del modelo [TENRUN    ] │
│ Tallas, colores o medidas                                              │
│ ┌ Nombre del eje 1 [Talla ] ─────┐ ┌ Nombre del eje 2 [Color ] ─────┐ │
│ │ Valores de «Talla» [      (+)] │ │ Valores de «Color» [      (+)] │ │
│ │ [26 ×] [27 ×] [28 ×]           │ │ [Negro ×] [Blanco ×]           │ │
│ └────────────────────────────────┘ │ [Quitar este eje]              │ │
│                                    └────────────────────────────────┘ │
│ Lo que comparten las variantes  (impuesto, costo y precio: PricingFieldset)
│ Vista previa — Se van a crear 6 variantes                              │
│   Nombre                       Código interno                          │
│   Tenis Runner · 26 · Negro    TENRUN-26-NEGRO                         │
│   …                                                                    │
│ [Guardar] [Cancelar]                                                   │
└────────────────────────────────────────────────────────────────────────┘
```

| Pieza | Qué hace | Regla |
|---|---|---|
| **Ejes** (`product-model-form.tsx`) | Hasta dos, con nombre libre; nacen como «Talla» y «Color» (la sugerencia) y se cambian («Medida», «Largo») o se quita el segundo («Quitar este eje» / «Agregar un segundo eje»). | Las reglas son las de shared (`productModelSchema`), las mismas del API. |
| **Valores como etiquetas** (`axis-values-input.tsx`) | Enter agrega lo escrito; pegar «26, 27, 28» agrega los tres; salir del campo también agrega. Cada etiqueta se quita con su ×. | Un valor repetido («Negro» y «negro», mismo SKU) entra marcado en rojo con ««negro» se repite en «Color»: quítalo.» y deshabilita Guardar. Dos ejes con el mismo nombre, igual. |
| **Lo que comparten** | `PricingFieldset`: impuesto, costo y precio, con las mismas etiquetas que el alta de un producto. | Vacío no viaja; `taxGroupId` null = el del negocio. |
| **Vista previa** | Cuenta las variantes y muestra el nombre y el SKU de cada una (`variantIdentity`). | Más de 200: «Serían N variantes y un modelo lleva hasta 200. Quita algunos valores de sus ejes.», sin tabla y sin Guardar. |
| **Guardar** | `POST /product-models`; al terminar abre la ficha del modelo. | Lo que falta (nombre, código, un eje sin valores) se dice al presionar Guardar. El 409 `products.model_variant_sku_taken` se pinta arriba (el texto del API dice qué SKU) y su renglón lleva «Ya existe»; el 409 `products.model_code_taken` va debajo del código. |

### 20.4 La ficha del modelo — `/catalog/product-models/$modelId` (`products:read`)

```
┌ Tenis Runner ──────────────────── [Ver sus variantes en Productos] [Volver a Productos]
│ Código del modelo: TENRUN
├ Existencia ────────────────────────────────────────────────────────────┤
│ Sucursal [Todas las sucursales ▾]                                       │
│ Talla \ Color   Negro   Blanco                                          │
│ 26                  4        4                                          │
│ 28                  4        0   ← en rojo, enlace a la variante        │
├ Tallas, colores o medidas ─────────────────────────────────────────────┤
│ Talla: [26 ×] [27 ×] [28 ×]  Nuevo valor de «Talla» [   ] [Agregar a «Talla»]
├ Precio y costo en bloque ──────────────────────────────────────────────┤
│ Costo [    ]  Precio de venta [    ]                                    │
│ [☐] Nombre                       Código interno    Costo    Precio      │
│ [☐] Tenis Runner · 26 · Negro    TENRUN-26-NEGRO  $450.00  $899.00      │
│ Se aplica a las 6 variantes del modelo.   [Guardar]                     │
└────────────────────────────────────────────────────────────────────────┘
```

| Pieza | Qué hace | Regla |
|---|---|---|
| **Existencia** (`model-stock-table.tsx`, componente `Table`) | `GET /product-models/:id/stock?warehouseId=`: un renglón por valor del eje 1 y una columna por valor del eje 2 (con un eje, una columna «Existencia»). Cada celda enlaza a `/catalog/products?open=<variante>`. | Una celda en 0 va en rojo y se anuncia «SKU: sin existencia». Una combinación sin variante vigente dice «—». «Sucursal» (`WarehouseSelect` con `scoped` y `allowAll`) solo con `warehouses:read`; sin sucursal, la suma del alcance. |
| **Valores** (`model-values-editor.tsx`) | Agregar (`POST …/values`) crea o reactiva variantes; quitar (`DELETE …/values?axis=&value=`) las archiva, sin confirmación (se revierte agregando el valor). | El 409 `products.model_value_in_stock` se muestra con su texto y la lista «SKU: cantidad». Sin `products:manage`, solo las etiquetas. |
| **Precio y costo en bloque** (`model-prices-form.tsx`) | `PATCH …/prices` con lo escrito; sin variantes elegidas va a todas, con elegidas solo a esas («Se aplica solo a las 2 variantes elegidas.»). | Sin precio ni costo: «Escribe el precio, el costo o los dos.». Al terminar: «Listo: N variantes con el precio o el costo nuevo.». Solo con `products:manage`. |

### 20.5 El listado de Productos sabe de modelos (`catalog.products.tsx`)

Con el módulo encendido, el listado de §6.1 suma la columna «Modelo» (el nombre del modelo de
cada variante, enlazado a su ficha; «—» en un producto sin modelo) y el filtro «Modelo»
(`product-model-filter.tsx`: «Todos los modelos» y los primeros 100 por nombre). El filtro
vive en la URL (`?model=<id>`): elegirlo pide `GET /products?modelId=` y la ficha del modelo
enlaza ahí con «Ver sus variantes en Productos». Abrir una variante y volver conserva el
filtro. Sin el módulo, el listado no cambia: ni columna, ni filtro, ni «Agregar modelo», y un
`?model=` en la URL no filtra nada.

### 20.6 La caja elige la talla y el color (`cart-search.tsx`, `variant-picker.tsx`)

Con el módulo encendido y al menos dos letras en la búsqueda de la Venta, los modelos que
coinciden (hasta 5, `GET /product-models?query=`) aparecen arriba de los productos: el
nombre, «CALC · Talla × Color» y el botón «Elegir». Elegir abre un `Dialog` con el nombre
del modelo y «Elige la variante que se lleva el cliente.»: un `fieldset` por valor del
primer eje («Talla 27») con un botón por valor del segundo, que dice su existencia en la
sucursal del turno («3 piezas disponibles») y su precio. La existencia sale de
`GET /pos/lookup/models/:id?warehouseId=` (`pos:sell`), que aplica las mismas reglas que la
búsqueda de la caja: lo vencido no cuenta, «Vender sin existencias» deja elegir una agotada
y «Mostrar existencias en el punto de venta» apagado esconde la cantidad. Una variante sin
existencia dice «Agotada»; una combinación archivada, «—» sin botón. Elegir agrega la
variante al carrito como cualquier producto y devuelve el foco al campo de búsqueda.
Escanear la etiqueta de una variante no pasa por el selector. Sin el módulo, la búsqueda no
cambia ni pide nada de modelos.

Con el renglón del modelo arriba, la lista no repite sus variantes (F10-VARIANT-14): la caja
pide `GET /pos/lookup?q=…&groupModels=true` y el API deja fuera las variantes de los mismos
modelos que caben arriba (`POS_MODEL_RESULTS`, la misma regla de `GET /product-models`). Así
un modelo de muchas tallas no ocupa los 20 lugares de la lista. Lo que solo encuentran las
variantes («Azul marino», «CALC-CHICA») no encuentra el modelo y sigue en la lista, y el
modelo que no cabe arriba deja sus variantes abajo. Sin el renglón (sin el módulo o sin
`products:read`), la caja no manda la marca y la lista es la de siempre.

## Apéndice — Documentos Relacionados

- [ARQUITECTURA.md](ARQUITECTURA.md) — Stack, multi-tenancy, seguridad, roadmap
- [CASOS_DE_USO.md](CASOS_DE_USO.md) — Casos de uso detallados con flujos alternativos
- [FLUJOS.md](FLUJOS.md) — Diagramas Mermaid de los flujos críticos
- [ControlDeInventario.md](ControlDeInventario.md) — Requerimientos originales del cliente
- [PuntoDeVenta.md](PuntoDeVenta.md) — Requerimientos originales del POS
- [SITIO-WEB.md](SITIO-WEB.md) — El sitio público de sellpointy.com: cómo se trabaja

---

*Documento de vistas y acciones de SellPoint. Los wireframes son ilustrativos; el diseño final será definido durante la Fase 0 con un sistema de diseño basado en shadcn/ui + Tailwind.*
