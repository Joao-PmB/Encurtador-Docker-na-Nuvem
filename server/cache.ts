// Cache em memória RAM com limite de itens.
// O Map guarda a ordem de inserção: o primeiro item é o usado há mais tempo (LRU).
export class Cache<T> {
  private itens = new Map<string, T>();
  constructor(private limite: number) {}

  buscar(codigo: string): T | undefined {
    const url = this.itens.get(codigo);
    if (url !== undefined) {
      this.itens.delete(codigo);
      this.itens.set(codigo, url);
    }
    return url;
  }

  guardar(codigo: string, url: T) {
    this.itens.delete(codigo);
    if (this.itens.size >= this.limite) {
      const maisAntigo = this.itens.keys().next().value;
      if (maisAntigo !== undefined) this.itens.delete(maisAntigo);
    }
    this.itens.set(codigo, url);
  }

  remover(codigo: string) {
    this.itens.delete(codigo);
  }

  get tamanho() {
    return this.itens.size;
  }
}
