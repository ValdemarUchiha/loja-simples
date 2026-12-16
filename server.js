require('dotenv').config();
const crypto = require('crypto');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(express.json());
app.use(express.static('public'));

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_KEY
);

const ADMIN_SENHA = process.env.ADMIN_SENHA || 'admin123';
const tokensAtivos = new Set();

function gerarTokenAdmin() {
  const token = crypto.randomBytes(24).toString('hex');
  tokensAtivos.add(token);
  return token;
}

function exigirAdmin(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : '';

  if (!token || !tokensAtivos.has(token)) {
    return res.status(401).json({ ok: false, erro: 'Acesso não autorizado. Faça login no painel admin.' });
  }

  next();
}

// Rota de teste de ligação com o banco
app.get('/api/teste', async (req, res) => {
  const { data, error } = await supabase.from('produtos').select('*');
  if (error) {
    return res.status(500).json({ ok: false, erro: error.message });
  }
  res.json({ ok: true, produtos: data });
});

// ==================== AUTENTICAÇÃO ADMIN ====================

app.post('/api/admin/login', (req, res) => {
  const { senha } = req.body || {};

  if (!senha || String(senha) !== String(ADMIN_SENHA)) {
    return res.status(401).json({ ok: false, erro: 'Senha de administrador incorreta.' });
  }

  const token = gerarTokenAdmin();
  res.json({ ok: true, token });
});

// ==================== PRODUTOS ====================

// Listar todos os produtos (público para a loja)
app.get('/api/produtos', async (req, res) => {
  const { data, error } = await supabase
    .from('produtos')
    .select('*')
    .order('id', { ascending: false });

  if (error) {
    return res.status(500).json({ ok: false, erro: error.message });
  }
  res.json({ ok: true, produtos: data });
});

// Cadastrar novo produto (protegido)
app.post('/api/produtos', exigirAdmin, async (req, res) => {
  const { nome, preco, stock } = req.body;

  if (!nome || String(nome).trim() === '') {
    return res.status(400).json({ ok: false, erro: 'O nome do produto é obrigatório.' });
  }

  const precoNum = Number(preco);
  const stockNum = Number(stock);

  if (Number.isNaN(precoNum) || precoNum < 0) {
    return res.status(400).json({ ok: false, erro: 'Preço inválido.' });
  }

  if (Number.isNaN(stockNum) || stockNum < 0) {
    return res.status(400).json({ ok: false, erro: 'Stock inválido.' });
  }

  const { data, error } = await supabase
    .from('produtos')
    .insert([{
      nome: String(nome).trim(),
      preco: precoNum,
      stock: Math.floor(stockNum)
    }])
    .select()
    .single();

  if (error) {
    return res.status(500).json({ ok: false, erro: error.message });
  }

  res.status(201).json({ ok: true, produto: data });
});

// Atualizar stock de um produto (protegido)
app.patch('/api/produtos/:id/stock', exigirAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const stockNum = Number(req.body.stock);

  if (!id || Number.isNaN(stockNum) || stockNum < 0) {
    return res.status(400).json({ ok: false, erro: 'Dados inválidos para atualizar o stock.' });
  }

  const { data, error } = await supabase
    .from('produtos')
    .update({ stock: Math.floor(stockNum) })
    .eq('id', id)
    .select()
    .single();

  if (error) {
    return res.status(500).json({ ok: false, erro: error.message });
  }

  res.json({ ok: true, produto: data });
});

// ==================== CLIENTES ====================

// Listar clientes cadastrados (protegido)
app.get('/api/clientes', exigirAdmin, async (req, res) => {
  const { data, error } = await supabase
    .from('perfis')
    .select('*')
    .order('criado_em', { ascending: false });

  if (error) {
    return res.status(500).json({ ok: false, erro: error.message });
  }

  res.json({ ok: true, clientes: data });
});

// Cadastrar cliente ao fazer pedido na loja (ou atualizar se o e-mail já existir)
app.post('/api/clientes', async (req, res) => {
  const { nome, email, telefone, endereco } = req.body;

  if (!nome || String(nome).trim() === '') {
    return res.status(400).json({ ok: false, erro: 'O nome do cliente é obrigatório.' });
  }

  const nomeLimpo = String(nome).trim();
  const emailLimpo = email && String(email).trim() !== ''
    ? String(email).trim().toLowerCase()
    : `${nomeLimpo.toLowerCase().replace(/[^a-z0-9]/g, '')}.${Date.now()}@cliente.local`;

  const { data, error } = await supabase
    .from('perfis')
    .upsert(
      [{
        nome: nomeLimpo,
        email: emailLimpo,
        telefone: telefone ? String(telefone).trim() : null,
        endereco: endereco ? String(endereco).trim() : null,
        cargo: 'cliente'
      }],
      { onConflict: 'email' }
    )
    .select()
    .single();

  if (error) {
    return res.status(500).json({ ok: false, erro: error.message });
  }

  res.status(201).json({ ok: true, cliente: data });
});

// ==================== PEDIDOS ====================

// Listar pedidos (protegido)
app.get('/api/pedidos', exigirAdmin, async (req, res) => {
  const { data, error } = await supabase
    .from('pedidos')
    .select('*')
    .order('criado_em', { ascending: false });

  if (error) {
    return res.status(500).json({ ok: false, erro: error.message });
  }

  res.json({ ok: true, pedidos: data });
});

// Criar pedido e descontar stock automaticamente (público na loja)
app.post('/api/pedidos', async (req, res) => {
  const { cliente_nome, cliente_telefone, cliente_endereco, itens } = req.body;

  if (!cliente_nome || String(cliente_nome).trim() === '') {
    return res.status(400).json({ ok: false, erro: 'O nome do cliente é obrigatório.' });
  }

  if (!Array.isArray(itens) || itens.length === 0) {
    return res.status(400).json({ ok: false, erro: 'O pedido precisa de ter pelo menos um item.' });
  }

  let total = 0;
  const resumoPartes = [];
  const atualizacoesStock = [];

  for (const item of itens) {
    const produtoId = Number(item.produto_id);
    const qtd = Math.floor(Number(item.quantidade));

    if (!produtoId || Number.isNaN(qtd) || qtd <= 0) {
      return res.status(400).json({ ok: false, erro: 'Item do pedido inválido.' });
    }

    const { data: prod, error: errProd } = await supabase
      .from('produtos')
      .select('id, nome, preco, stock')
      .eq('id', produtoId)
      .single();

    if (errProd || !prod) {
      return res.status(400).json({ ok: false, erro: `Produto #${produtoId} não encontrado.` });
    }

    if (prod.stock < qtd) {
      return res.status(400).json({
        ok: false,
        erro: `Stock insuficiente para "${prod.nome}" (disponível: ${prod.stock}).`
      });
    }

    const novoStock = prod.stock - qtd;
    atualizacoesStock.push({ id: prod.id, novoStock });

    total += Number(prod.preco) * qtd;
    resumoPartes.push(`${prod.nome} x${qtd}`);
  }

  for (const att of atualizacoesStock) {
    const { data: prodAtualizado, error: errStock } = await supabase
      .from('produtos')
      .update({ stock: att.novoStock })
      .eq('id', att.id)
      .select('id, stock')
      .single();

    if (errStock || !prodAtualizado) {
      return res.status(500).json({
        ok: false,
        erro: 'Erro ao atualizar o stock: ' + (errStock ? errStock.message : 'falha na gravação')
      });
    }
  }

  const { data: pedido, error: errPedido } = await supabase
    .from('pedidos')
    .insert([{
      cliente_nome: String(cliente_nome).trim(),
      cliente_telefone: cliente_telefone ? String(cliente_telefone).trim() : null,
      cliente_endereco: cliente_endereco ? String(cliente_endereco).trim() : null,
      resumo_itens: resumoPartes.join(', '),
      total: Number(total.toFixed(2)),
      estado: 'pendente'
    }])
    .select()
    .single();

  if (errPedido) {
    return res.status(500).json({ ok: false, erro: errPedido.message });
  }

  res.status(201).json({ ok: true, pedido });
});

// Atualizar estado de atendimento do pedido e devolver stock se cancelar (protegido)
app.patch('/api/pedidos/:id/estado', exigirAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const { estado } = req.body;
  const estadosValidos = ['pendente', 'preparando', 'entregue', 'cancelado'];

  if (!id || !estadosValidos.includes(estado)) {
    return res.status(400).json({ ok: false, erro: 'Estado de pedido inválido.' });
  }

  const { data: pedidoAtual, error: errBusca } = await supabase
    .from('pedidos')
    .select('*')
    .eq('id', id)
    .single();

  if (errBusca || !pedidoAtual) {
    return res.status(404).json({ ok: false, erro: 'Pedido não encontrado.' });
  }

  if (estado === 'cancelado' && pedidoAtual.estado !== 'cancelado' && pedidoAtual.resumo_itens) {
    const partes = pedidoAtual.resumo_itens.split(',').map(p => p.trim());
    for (const parte of partes) {
      const match = parte.match(/^(.*)\sx(\d+)$/);
      if (match) {
        const nomeProd = match[1].trim();
        const qtdDevolver = Number(match[2]);

        const { data: prod } = await supabase
          .from('produtos')
          .select('id, stock')
          .eq('nome', nomeProd)
          .single();

        if (prod && qtdDevolver > 0) {
          await supabase
            .from('produtos')
            .update({ stock: prod.stock + qtdDevolver })
            .eq('id', prod.id);
        }
      }
    }
  }

  const { data, error } = await supabase
    .from('pedidos')
    .update({ estado })
    .eq('id', id)
    .select()
    .single();

  if (error) {
    return res.status(500).json({ ok: false, erro: error.message });
  }

  res.json({ ok: true, pedido: data });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Servidor a rodar em http://localhost:${PORT}`);
});