// Bounded arithmetic parser; expressions are never evaluated as code.
export function calculate(expression) {
  if (typeof expression !== 'string' || !expression.trim() || expression.length > 256) {
    throw new Error('Provide an arithmetic expression of at most 256 characters.');
  }
  let position = 0;
  let depth = 0;

  function skipWhitespace() {
    while (/\s/.test(expression[position] || '') && position < expression.length) position++;
  }

  function take(character) {
    skipWhitespace();
    if (expression[position] !== character) return false;
    position++;
    return true;
  }

  function checked(value) {
    if (!Number.isFinite(value)) throw new Error('The result is not a finite number.');
    return value;
  }

  function primary() {
    if (++depth > 64) throw new Error('Expression nesting is too deep.');
    try {
      if (take('(')) {
        const value = sum();
        if (!take(')')) throw new Error('Missing closing parenthesis.');
        return value;
      }
      skipWhitespace();
      const match = expression.slice(position).match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/);
      if (!match) throw new Error('Expected a number or parenthesized expression.');
      position += match[0].length;
      return checked(Number(match[0]));
    } finally {
      depth--;
    }
  }

  function power() {
    const value = primary();
    return take('^') ? checked(value ** unary()) : value;
  }

  function unary() {
    if (take('+')) return unary();
    if (take('-')) return checked(-unary());
    return power();
  }

  function product() {
    let value = unary();
    while (true) {
      if (take('*')) value = checked(value * unary());
      else if (take('/')) {
        const divisor = unary();
        if (divisor === 0) throw new Error('Division by zero.');
        value = checked(value / divisor);
      } else if (take('%')) {
        const divisor = unary();
        if (divisor === 0) throw new Error('Division by zero.');
        value = checked(value % divisor);
      } else return value;
    }
  }

  function sum() {
    let value = product();
    while (true) {
      if (take('+')) value = checked(value + product());
      else if (take('-')) value = checked(value - product());
      else return value;
    }
  }

  const result = sum();
  skipWhitespace();
  if (position !== expression.length) throw new Error('Unsupported character or operation.');
  return result;
}
