# cp-judge

Juez local estilo Codeforces. Servidor Node sin dependencias: compila tu C++, lo corre
contra cada test con límite de tiempo y memoria, y te muestra el veredicto por caso.

## Uso

```bash
node ~/cp-judge/server.js        # http://localhost:8080   (PORT=9000 para cambiarlo)
```

Atajos: `Ctrl+Enter` envía, `Ctrl+Shift+Enter` corre con tu propia entrada.
El código se guarda solo en `localStorage`, por problema.

## Flujo de trabajo

1. Le pasás el enunciado a Claude Code en el chat.
2. Claude escribe `problems/<slug>/` con el enunciado y el set de tests
   (casos borde, mínimos, máximos, aleatorios, adversarios).
3. Tocás ⟳ en la barra lateral y mandás tu solución.

## Estructura de un problema

```
problems/mi-problema/
├── config.json        # opcional
├── statement.md       # opcional, markdown + LaTeX ($...$ y $$...$$)
└── tests/
    ├── 01-muestra.in
    ├── 01-muestra.out
    ├── 02-n-minimo.in
    └── 02-n-minimo.out
```

Cada `X.in` se aparea con `X.out` (también sirve `.ans` o `.expected`).
Los tests se ordenan por nombre con orden natural, así que conviene numerarlos.

### config.json

```json
{
  "title": "Máxima suma de subarreglo",
  "timeLimitMs": 1000,
  "memoryLimitMb": 256,
  "checker": "token",
  "epsilon": 1e-6,
  "compileFlags": ["-O2", "-std=c++20"]
}
```

| campo | default | notas |
|---|---|---|
| `checker` | `token` | `token`: compara tokens ignorando espacios/saltos. `exact`: byte a byte (ignora espacios al final de línea). `float`: como `token` pero con tolerancia `epsilon` (absoluta o relativa) en los números. |
| `timeLimitMs` | 1000 | se mata el proceso a TL + 400 ms de gracia |
| `memoryLimitMb` | 256 | vía `ulimit -v` |

## Veredictos

`AC` correcto · `WA` respuesta incorrecta (te dice el primer token que difiere) ·
`TLE` excedió el tiempo · `MLE` excedió la memoria · `RE` señal o exit code ≠ 0 ·
`OLE` salida > 8 MB · `CE` no compila · `NO-ANS` el test no tiene `.out`.

## Detalles de implementación

- Los binarios se cachean en `.work/<sha1 del código>/`, así que reenviar el mismo
  código no recompila. Se conservan los 40 más recientes.
- La memoria pico se mide leyendo `VmHWM` de `/proc/<pid>/status` cada 12 ms;
  en programas muy cortos puede quedar en 0.
- El servidor escucha solo en `127.0.0.1` y ejecuta código arbitrario sin sandbox
  más allá de los límites de tiempo y memoria: es para tu propio código, no lo expongas.
