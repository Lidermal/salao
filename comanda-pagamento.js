/**
 * Telefone obrigatório, busca por 4 últimos dígitos e forma de pagamento na comanda.
 * Carregar DEPOIS de script.js e despesas-extra.js. Requer supabase_formas_pagamento.sql.
 */
(function () {
    const F = { pix: ['Pix', 'Pix'], dinheiro: ['Dinheiro', 'Dinheiro'], credito: ['Crédito', 'Cartão Crédito'], debito: ['Débito', 'Cartão Débito'] };
    const esc = t => Perm.esc(t);
    const val = id => (document.getElementById(id)?.value || '').trim();
    const dig = t => String(t || '').replace(/\D/g, '');
    const cents = v => Math.round((Number(v) || 0) * 100);
    const soma = p => Object.keys(F).reduce((a, k) => a + cents(p?.[k]), 0);
    const semAcento = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const resumo = p => Object.keys(F).filter(k => cents(p?.[k]) > 0).map(k => `${F[k][0]}: <b>${U.money(p[k])}</b>`).join('<br>');
    const modal = html => {
        const c = document.getElementById('modal-container');
        c.innerHTML = `<div class="modal"><button class="modal-close" onclick="Modals.close()"><i class="ph ph-x"></i></button>${html}</div>`;
        c.classList.remove('hidden');
    };

    // ---------- 1. NOME E TELEFONE OBRIGATÓRIOS ----------
    function valido(nome, fone) {
        const n = dig(val(fone)).length; // lê o telefone digitado no campo
        if (val(nome) && (n === 10 || n === 11)) return true;
        UI.toast('Informe o nome e o telefone com DDD (10 ou 11 números).', 'error');
        return false;
    }
    function exigir(metodo, checar) {
        const orig = Actions[metodo];
        Actions[metodo] = async function (e, ...rest) {
            e.preventDefault();
            if (!checar()) return;
            return orig.call(Actions, e, ...rest);
        };
    }
    exigir('saveClient', () => valido('fc-nome', 'fc-fone'));
    exigir('createComanda', () => val('fcom-cli') !== 'NEW' || valido('fcom-new-nome', 'fcom-new-fone'));
    exigir('createAppointment', () => val('fa-cli') !== 'NEW' || valido('fa-new-nome', 'fa-new-fone'));

    // ---------- 2. BUSCA POR NOME OU 4 ÚLTIMOS DÍGITOS ----------
    async function prepararBusca() {
        const ul = document.getElementById('options-fcom-cli');
        if (!ul) return;
        const label = document.querySelector('#fcom-new-fone')?.parentElement.querySelector('label');
        if (label) label.textContent = 'WhatsApp com DDD (obrigatório)';
        const busca = document.querySelector('#menu-fcom-cli input');
        if (busca) busca.placeholder = 'Nome ou 4 últimos dígitos';

        let todos = [];
        for (let i = 0; ; i += 1000) {
            const { data, error } = await db.from('clients').select('id,name,phone').order('name').range(i, i + 999);
            if (error) return UI.toast('Erro ao carregar clientes: ' + error.message, 'error');
            todos = todos.concat(data);
            if (data.length < 1000) break;
        }
        const novo = ul.querySelector('li').outerHTML;
        ul.innerHTML = novo + todos.map(c => {
            const fim = dig(c.phone).slice(-4);
            return `<li data-id="${c.id}" data-nome="${esc(c.name)}" data-fim="${fim}">${esc(c.name)} <small style="color:var(--muted)">${fim ? 'final ' + fim : 'sem telefone'}</small></li>`;
        }).join('');
        ul.querySelectorAll('li[data-id]').forEach(li => li.onclick = () => CustomSelect.select('fcom-cli', li.dataset.id, li.dataset.nome));
        if (busca?.value) CustomSelect.filter('fcom-cli', busca.value);
    }
    const filtrar = CustomSelect.filter;
    CustomSelect.filter = function (id, termo) {
        if (id !== 'fcom-cli') return filtrar.call(CustomSelect, id, termo);
        const t = semAcento(termo.trim());
        document.querySelectorAll('#options-fcom-cli li[data-id]').forEach(li => {
            const ok = /^\d+$/.test(t) ? li.dataset.fim.startsWith(t) : semAcento(li.dataset.nome).includes(t);
            li.style.display = ok ? 'block' : 'none';
        });
    };

    // ---------- 3. FORMAS DE PAGAMENTO ----------
    function pedirFormas(total, inicial, botao, aoConfirmar) {
        modal(`<h3>Forma de pagamento</h3>
            <p style="margin:8px 0 16px">Total: <b style="font-size:1.6rem">${U.money(total)}</b></p>
            ${Object.keys(F).map(k => `<div class="input-group" style="margin-bottom:10px"><label>${F[k][0]}</label>
                <div style="display:flex;gap:8px"><input type="number" id="fp-${k}" step="0.01" min="0" value="${inicial?.[k] || ''}">
                <button type="button" class="btn-secondary" style="width:auto" data-tudo="${k}">Tudo</button></div></div>`).join('')}
            <p id="fp-saldo" style="margin:12px 0;font-weight:700"></p>
            <button class="btn-primary" id="fp-ok">${botao}</button>`);
        const ler = () => Object.fromEntries(Object.keys(F).map(k => [k, cents(val('fp-' + k)) / 100]));
        const ok = document.getElementById('fp-ok');
        const atualizar = () => {
            const dif = cents(total) - soma(ler());
            const negativo = Object.values(ler()).some(v => v < 0);
            document.getElementById('fp-saldo').textContent = dif === 0 ? 'Valores conferem.' : (dif > 0 ? 'Falta ' : 'Sobra ') + U.money(Math.abs(dif) / 100);
            ok.disabled = dif !== 0 || negativo;
            ok.style.opacity = ok.disabled ? .5 : 1;
        };
        Object.keys(F).forEach(k => document.getElementById('fp-' + k).oninput = atualizar);
        document.querySelectorAll('[data-tudo]').forEach(b => b.onclick = () => {
            Object.keys(F).forEach(k => document.getElementById('fp-' + k).value = k === b.dataset.tudo ? Number(total).toFixed(2) : '');
            atualizar();
        });
        ok.onclick = () => { ok.disabled = true; aoConfirmar(ler()); };
        atualizar();
    }

    async function faturar(id, plano) {
        UI.showLoading('Fechando comanda...');
        let fechou = false;
        try {
            const agora = new Date().toISOString();
            // só fecha se ainda estiver aberta (evita cobrança em dobro)
            const { data: rows, error } = await db.from('comandas').update({ status: 'fechada', created_at: agora })
                .eq('id', id).eq('status', 'aberta').select('*, clients(name)');
            if (error) throw error;
            if (!rows.length) throw new Error('Esta comanda já foi fechada.');
            fechou = true;
            const c = rows[0], total = Number(c.total) || 0;
            if (plano && cents(total) !== soma(plano)) throw new Error('O total mudou. Informe as formas novamente.');

            if (total > 0) {
                const { data: abertas, error: e1 } = await db.from('debts').select('*').eq('client_id', c.client_id).gt('remaining_amount', 0).limit(1);
                if (e1) throw e1;
                const d = abertas[0];
                const novo = Object.fromEntries(Object.keys(F).map(k => [k, (cents(d?.payment_plan?.[k]) + cents(plano[k])) / 100]));
                const res = d
                    ? await db.from('debts').update({ total_amount: Number(d.total_amount) + total, remaining_amount: Number(d.remaining_amount) + total, comanda_ticket: d.comanda_ticket + ', ' + c.ticket, created_at: agora, payment_plan: novo }).eq('id', d.id)
                    : await db.from('debts').insert({ client_id: c.client_id, total_amount: total, remaining_amount: total, comanda_ticket: c.ticket, created_at: agora, payment_plan: novo });
                if (res.error) throw res.error;
            }
            fechou = false; // cobrança gravada: não reverter daqui em diante

            const nome = c.clients?.name || 'Cliente';
            const comis = {};
            let custo = 0;
            (c.items || []).forEach(i => {
                if (i.type === 'service' && i.cost) custo += i.price * i.cost / 100;
                if (i.commission) {
                    const p = i.prof_name || 'Profissional Desconhecido';
                    comis[p] = (comis[p] || 0) + i.price * i.commission / 100;
                }
            });
            const desp = Object.entries(comis).filter(([, v]) => v > 0).map(([p, v]) => ({ description: `Comissão ${p}: Comanda ${c.ticket} | Cliente: ${nome}`, amount: v, category: 'Comissões', date: agora }));
            if (custo > 0) desp.push({ description: `Custo Retido: Comanda ${c.ticket} | Cliente: ${nome}`, amount: custo, category: 'Custos Fixos', date: agora });
            if (desp.length) {
                const { error: e2 } = await db.from('despesas').insert(desp);
                if (e2) throw new Error('Cobrança criada, mas as comissões falharam (reabra e feche de novo): ' + e2.message);
            }
            Modals.close(); UI.toast('Comanda fechada e enviada para Cobranças.'); Render.comandas();
        } catch (err) {
            if (fechou) await db.from('comandas').update({ status: 'aberta' }).eq('id', id);
            Modals.close(); UI.toast('Erro: ' + err.message, 'error'); Render.comandas();
        } finally { UI.hideLoading(); }
    }

    Actions.closeComanda = async function (id) {
        const { data: c, error } = await db.from('comandas').select('total').eq('id', id).single();
        if (error) return UI.toast('Erro: ' + error.message, 'error');
        if (Number(c.total) > 0) pedirFormas(c.total, null, 'Faturar e enviar para cobrança', p => faturar(id, p));
        else UI.confirm('Fechar esta comanda sem valor?', () => faturar(id, null));
    };

    // ---------- COBRANÇA: CONFIRMAR E RECONFIRMAR ----------
    const buscarDivida = id => db.from('debts').select('*, clients(name)').eq('id', id).single();

    async function receber(id) {
        const { data: d, error } = await buscarDivida(id);
        if (error) return UI.toast('Erro: ' + error.message, 'error');
        const falta = Number(d.remaining_amount);
        if (!(falta > 0)) return UI.toast('Esta cobrança já foi recebida.', 'error');
        // desconto, reabertura ou cobrança antiga: os valores precisam ser ajustados
        if (soma(d.payment_plan) !== cents(falta)) {
            return pedirFormas(falta, d.payment_plan, 'Salvar formas de pagamento', async p => {
                const { error: e } = await db.from('debts').update({ payment_plan: p }).eq('id', id);
                if (e) return UI.toast('Erro: ' + e.message, 'error');
                Modals.close(); Render.cobrancas('pendentes');
            });
        }
        const texto = `<b>${esc(d.clients?.name)}</b><br>${resumo(d.payment_plan)}<br>Total: <b>${U.money(falta)}</b>`;
        UI.confirm(`Confirmar o recebimento?<br><br>${texto}`, () =>
            UI.confirm(`<b>Reconfirme:</b> o dinheiro foi mesmo recebido?<br><br>${texto}<br><small>Os valores vão para o Caixa e o Faturamento.</small>`, () => lancar(d)));
    }

    async function lancar(d) {
        UI.showLoading('Registrando recebimento...');
        try {
            const plano = d.payment_plan, pd = { ...(d.payment_details || {}) };
            Object.keys(F).forEach(k => { if (plano[k]) pd[k] = (Number(pd[k]) || 0) + plano[k]; });
            const { data: ok, error } = await db.from('debts').update({ remaining_amount: 0, payment_details: pd })
                .eq('id', d.id).eq('remaining_amount', d.remaining_amount).select('id');
            if (error) throw error;
            if (!ok.length) throw new Error('A cobrança mudou. Atualize a tela e confira.');
            const date = new Date().toISOString();
            const linhas = Object.keys(F).filter(k => plano[k] > 0).map(k => ({ description: `Pgto Comanda(s): ${d.comanda_ticket} | Cliente: ${d.clients?.name || 'Não informado'}`, amount: plano[k], category: F[k][1], date }));
            const { error: e2 } = await db.from('despesas').insert(linhas);
            if (e2) {
                await db.from('debts').update({ remaining_amount: d.remaining_amount, payment_details: d.payment_details }).eq('id', d.id);
                throw e2;
            }
            UI.toast('Recebimento lançado no Caixa.');
            Render.cobrancas('pagos');
        } catch (err) { UI.toast('Erro: ' + err.message, 'error'); }
        finally { UI.hideLoading(); }
    }

    const cobrancas = Render.cobrancas;
    Render.cobrancas = async function (tab = 'pendentes') {
        await cobrancas.call(Render, tab);
        if (tab !== 'pendentes') return;
        const { data } = await db.from('debts').select('id,remaining_amount,payment_plan').gt('remaining_amount', 0);
        (data || []).forEach(d => {
            const btn = document.querySelector(`#cobrancas-list button[onclick*="'debitar', '${d.id}'"]`);
            if (!btn || btn.dataset.ok) return;
            btn.dataset.ok = '1';
            const confere = soma(d.payment_plan) === cents(d.remaining_amount);
            btn.innerHTML = confere ? '<i class="ph ph-check-circle"></i> Confirmar recebimento' : '<i class="ph ph-pencil"></i> Ajustar formas de pagamento';
            btn.parentElement.insertAdjacentHTML('beforebegin', `<div style="padding:12px 20px;background:#fff">${confere ? resumo(d.payment_plan) : 'As formas informadas não batem com o valor a pagar.'}</div>`);
        });
    };

    const abrir = Modals.open;
    Modals.open = async function (tipo, p1) {
        if (tipo === 'debitar') return receber(p1);
        const r = await abrir.apply(Modals, arguments);
        if (tipo === 'comanda') await prepararBusca();
        return r;
    };
})();
