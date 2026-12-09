"""Style anchor: a small, tested function the agent should mirror."""


def fib(n):
    """Return the nth Fibonacci number (n >= 0)."""
    a, b = 0, 1
    for _ in range(n):
        a, b = b, a + b
    return a
