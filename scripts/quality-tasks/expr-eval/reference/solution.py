def _tokenize(s):
    tokens = []
    i = 0
    n = len(s)
    while i < n:
        c = s[i]
        if c.isspace():
            i += 1
            continue
        if c.isdigit():
            j = i
            while j < n and s[j].isdigit():
                j += 1
            tokens.append(("num", int(s[i:j])))
            i = j
            continue
        if c in "+-*/%^()":
            tokens.append((c, c))
            i += 1
            continue
        raise ValueError(f"unexpected character: {c!r}")
    return tokens


class _Parser:
    def __init__(self, tokens):
        self.tokens = tokens
        self.pos = 0

    def peek(self):
        if self.pos < len(self.tokens):
            return self.tokens[self.pos]
        return None

    def take(self):
        tok = self.peek()
        if tok is None:
            raise ValueError("unexpected end of expression")
        self.pos += 1
        return tok

    def parse(self):
        if not self.tokens:
            raise ValueError("empty expression")
        value = self.expr()
        if self.pos != len(self.tokens):
            raise ValueError(f"trailing token: {self.tokens[self.pos][0]!r}")
        return value

    def expr(self):
        value = self.term()
        while self.peek() is not None and self.peek()[0] in ("+", "-"):
            op = self.take()[0]
            rhs = self.term()
            value = value + rhs if op == "+" else value - rhs
        return value

    def term(self):
        value = self.unary()
        while self.peek() is not None and self.peek()[0] in ("*", "/", "%"):
            op = self.take()[0]
            rhs = self.unary()
            if op == "*":
                value = value * rhs
            elif op == "/":
                if rhs == 0:
                    raise ValueError("division by zero")
                value = value / rhs
            else:
                if rhs == 0:
                    raise ValueError("modulo by zero")
                value = value % rhs
        return value

    def unary(self):
        tok = self.peek()
        if tok is not None and tok[0] in ("+", "-"):
            op = self.take()[0]
            value = self.unary()
            return value if op == "+" else -value
        return self.power()

    def power(self):
        base = self.atom()
        tok = self.peek()
        if tok is not None and tok[0] == "^":
            self.take()
            exponent = self.unary()
            if not isinstance(exponent, int) or isinstance(exponent, bool) or exponent < 0:
                raise ValueError("exponent must be a non-negative integer")
            return base ** exponent
        return base

    def atom(self):
        tok = self.take()
        if tok[0] == "num":
            return tok[1]
        if tok[0] == "(":
            value = self.expr()
            closing = self.take()
            if closing[0] != ")":
                raise ValueError("expected ')'")
            return value
        raise ValueError(f"unexpected token: {tok[0]!r}")


def evaluate(expr):
    if not isinstance(expr, str):
        raise ValueError("expression must be a string")
    return _Parser(_tokenize(expr)).parse()
