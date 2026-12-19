# Máxima suma de subarreglo

Te dan un arreglo $a_1, a_2, \dots, a_n$. Encontrá la **suma máxima de un subarreglo contiguo no vacío**.

## Entrada

- Primera línea: un entero $n$ $(1 \le n \le 2 \cdot 10^5)$.
- Segunda línea: $n$ enteros $a_i$ $(-10^9 \le a_i \le 10^9)$.

## Salida

Un único entero: la máxima suma posible.

## Ejemplo

```
5
-2 1 -3 4 -1
```
```
4
```

## Trampas que cubren los tests

- El subarreglo debe ser **no vacío**: si todos los elementos son negativos, la respuesta es el máximo elemento (no `0`).
- La respuesta puede llegar a $2 \cdot 10^{14}$: hace falta `long long`.
- $n = 1$.
