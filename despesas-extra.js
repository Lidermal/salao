/**
 * DESPESAS EXTRA - Amor que Cuida (v2: inclui filtro do Fluxo de Caixa)
 * Adiciona: Custo Fixo mensal recorrente, Custo Parcelado, Conta de Consumo (valor variável)
 * e a tela "Gerenciar Despesas Manuais" (cancelamento sem apagar o histórico).
 * Carregar DEPOIS do script.js. Requer o SQL supabase_despesas_recorrentes.sql.
 */
(function () {
    const CAT_PARC = 'Custos Parcelados';
    const CAT_CONTA = 'Contas Variáveis';
    const esc = t => Perm.esc(t);
    const fd = s => s ? String(s).slice(0, 10).split('-').reverse().join('/') : '';
    const curMonth = () => U.iso(new Date()).slice(0, 7);

    // ---------- CSS ----------
    const st = document.createElement('style');
    st.textContent = `
    .rec-badge{display:inline-block;font-size:.7rem;font-weight:700;padding:3px 10px;border-radius:20px;text-transform:uppercase;letter-spacing:.5px}
    .rec-fixo{background:#ffebee;color:#d32f2f}.rec-parcelado{background:#f3e5f5;color:#8e24aa}.rec-variavel{background:#e3f2fd;color:#1565c0}
    .rec-hist{margin-top:10px;font-size:.85rem}.rec-hist summary{cursor:pointer;color:var(--primary);font-weight:700}
    .rec-hist-row{display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px dashed #eee}
    .rec-alert{background:#fff3e0;border:1px solid #ffb74d;border-radius:12px;padding:12px 15px;margin-bottom:12px;color:#e65100;font-size:.9rem}
    `;
    document.head.appendChild(st);

    // ---------- MOTOR DE RECORRÊNCIA ----------
    const Recurring = {
        _busy: false,
        // Soma n meses a uma data ISO, mantendo o dia (limitado ao último dia do mês)
        addMonths(iso, n, day) {
            const [y, m, d] = iso.split('-').map(Number);
            const t = new Date(Date.UTC(y, m - 1 + n, 1));
            const yy = t.getUTCFullYear(), mm = t.getUTCMonth();
            const last = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
            const dd = Math.min(day || d, last);
            return `${yy}-${String(mm + 1).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
        },
        dueList(r, today) { // vencimentos já ocorridos até hoje
            const day = Number(r.start_date.split('-')[2]);
            const max = r.kind === 'parcelado' ? r.installments : 600;
            const out = [];
            for (let k = 0; k < max; k++) {
                const due = this.addMonths(r.start_date, k, day);
                if (due > today) break;
                out.push({ k, due, ref: r.kind === 'parcelado' ? `P${k + 1}` : due.slice(0, 7) });
            }
            return out;
        },
        nextDue(r, today) {
            const day = Number(r.start_date.split('-')[2]);
            const max = r.kind === 'parcelado' ? r.installments : 600;
            for (let k = 0; k < max; k++) {
                const due = this.addMonths(r.start_date, k, day);
                if (due > today) return due;
            }
            return null;
        },
        // Lança no caixa tudo que já venceu (idempotente)
        async sync() {
            for (let i = 0; this._busy && i < 25; i++) await new Promise(r => setTimeout(r, 200)); // espera uma sincronização em andamento
            this._busy = true;
            const res = { inserted: 0, error: null };
            try {
                const today = U.iso(new Date());
                const { data: recs, error } = await db.from('despesas_recorrentes').select('*').eq('status', 'ativo').in('kind', ['fixo', 'parcelado']);
                if (error) { res.error = error.message; return res; }
                if (!recs || !recs.length) return res;
                const { data: ex } = await db.from('despesas').select('recurring_id, ref').in('recurring_id', recs.map(r => r.id));
                const have = new Set((ex || []).map(e => e.recurring_id + '|' + e.ref));
                const rows = [];
                recs.forEach(r => {
                    this.dueList(r, today).forEach(p => {
                        if (have.has(r.id + '|' + p.ref)) return;
                        const isP = r.kind === 'parcelado';
                        rows.push({
                            description: isP ? `Parcela ${p.k + 1}/${r.installments}: ${r.description}` : `Custo Fixo: ${r.description} (${p.due.slice(5, 7)}/${p.due.slice(0, 4)})`,
                            amount: Number(r.amount),
                            category: isP ? CAT_PARC : 'Custos Fixos',
                            date: p.due === today ? new Date().toISOString() : `${p.due}T12:00:00Z`,
                            recurring_id: r.id,
                            ref: p.ref
                        });
                    });
                });
                if (rows.length) {
                    let { error: e2 } = await db.from('despesas').upsert(rows, { onConflict: 'recurring_id,ref', ignoreDuplicates: true });
                    if (e2) { // plano B: insere linha a linha (ignora apenas duplicados)
                        console.warn('Recorrência (upsert falhou, tentando inserir um a um):', e2.message);
                        e2 = null;
                        for (const row of rows) {
                            const { error: e3 } = await db.from('despesas').insert(row);
                            if (e3 && e3.code !== '23505') e2 = e3;
                        }
                    }
                    if (e2) { console.warn('Recorrência:', e2.message); res.error = e2.message; }
                    else res.inserted = rows.length;
                }
            } catch (e) { console.warn('Recorrência (sync):', e); res.error = e.message || String(e); }
            finally { this._busy = false; }
            return res;
        }
    };
    window.Recurring = Recurring;

    // ---------- MODAIS ----------
    function showModal(inner) {
        const cont = document.getElementById('modal-container');
        if (!cont) return;
        cont.innerHTML = `<div class="modal"><button class="modal-close" onclick="Modals.close()"><i class="ph ph-x"></i></button>${inner}</div>`;
        cont.classList.remove('hidden');
    }

    function openDespesa() {
        showModal(`<h3>Lançamento de Despesa Manual</h3>
        <form onsubmit="DespesasExtra.createDespesa(event)">
            <div class="input-group"><label>Descrição da Saída</label><input type="text" id="fd-desc" required></div>
            <div class="input-group"><label>Categoria do Gasto</label>
                <select id="fd-cat" required style="padding:1.2rem" onchange="DespesasExtra.onCat(this.value)">
                    <option value="Custos Fixos">Custo Fixo (repete todo mês: aluguel, internet...)</option>
                    <option value="Custos Variáveis">Custo Variável (Insumos)</option>
                    <option value="Pessoal/Pagamentos">Pessoal (Salários, Retiradas)</option>
                    <option value="PARCELADO">Custo Parcelado (compra em parcelas)</option>
                    <option value="CONTA_VARIAVEL">Conta de Consumo (água, energia... valor muda todo mês)</option>
                </select></div>
            <div id="fd-fixo-extra" class="input-group" style="background:#fff3e0;padding:12px;border-radius:12px;border:1px solid #ffb74d">
                <label>Data da 1ª cobrança</label><input type="date" id="fd-date" value="${U.iso(new Date())}">
                <p style="font-size:.8rem;color:#e65100;margin-top:8px"><i class="ph ph-arrow-clockwise"></i> Será lançado automaticamente todo mês, no mesmo dia, até você cancelar em <b>Gerenciar Despesas Manuais</b>. Se a data for passada, os meses desde então também serão lançados.</p>
            </div>
            <div class="input-group"><label>Valor (R$)</label><input type="number" id="fd-val" step="0.01" min="0.01" required style="padding:1.2rem"></div>
            <button type="submit" class="btn-primary" style="padding:1.2rem">Registrar Saída</button>
        </form>`);
    }

    function openParcelada(desc) {
        showModal(`<h3>Custo Parcelado</h3>
        <form onsubmit="DespesasExtra.saveParcelado(event)">
            <div class="input-group"><label>Descrição</label><input type="text" id="fp2-desc" value="${esc(desc || '')}" required placeholder="Ex: Cadeira de barbeiro"></div>
            <div style="display:flex;gap:10px">
                <div class="input-group"><label>Nº de parcelas</label><input type="number" id="fp2-n" min="2" max="60" value="2" required oninput="DespesasExtra.previewParc()"></div>
                <div class="input-group"><label>Valor de cada parcela (R$)</label><input type="number" id="fp2-val" step="0.01" min="0.01" required oninput="DespesasExtra.previewParc()"></div>
            </div>
            <div class="input-group"><label>Data da 1ª parcela</label><input type="date" id="fp2-date" value="${U.iso(new Date())}" required></div>
            <div id="fp2-preview" style="background:#f3e5f5;color:#8e24aa;padding:12px;border-radius:12px;margin-bottom:15px;font-weight:700;text-align:center">Total: R$ 0,00</div>
            <p style="font-size:.8rem;color:var(--muted);margin-bottom:15px"><i class="ph ph-info"></i> Cada parcela entra como despesa no Fluxo de Caixa e nos relatórios na data do seu vencimento.</p>
            <button type="submit" class="btn-primary" style="padding:1.2rem;background:#8e24aa">Registrar Parcelamento</button>
        </form>`);
    }

    function openConta(desc) {
        showModal(`<h3>Conta de Consumo (valor variável)</h3>
        <form onsubmit="DespesasExtra.saveConta(event)">
            <div class="input-group"><label>Nome da conta</label><input type="text" id="fc2-desc" value="${esc(desc || '')}" required placeholder="Ex: Conta de Água, Energia"></div>
            <p style="font-size:.85rem;color:var(--muted);margin-bottom:12px"><i class="ph ph-info"></i> O valor muda todo mês, então você lança manualmente a cada fatura. O sistema avisa em Despesas quando o mês ainda estiver pendente.</p>
            <div class="input-group" style="background:#e3f2fd;padding:12px;border-radius:12px">
                <label>Já lançar a fatura deste mês? (opcional)</label>
                <input type="number" id="fc2-val" step="0.01" min="0" placeholder="Valor em R$ (deixe vazio para lançar depois)">
            </div>
            <button type="submit" class="btn-primary" style="padding:1.2rem;background:#1565c0">Cadastrar Conta</button>
        </form>`);
    }

    function openLancarConta(id, name) {
        showModal(`<h3>Lançar fatura: ${esc(name)}</h3>
        <form onsubmit="DespesasExtra.lancarConta(event,'${id}')">
            <div class="input-group"><label>Mês de referência</label><input type="month" id="fl-mes" value="${curMonth()}" max="${curMonth()}" required></div>
            <div class="input-group"><label>Valor da fatura (R$)</label><input type="number" id="fl-val" step="0.01" min="0.01" required style="padding:1.2rem;font-size:1.2rem"></div>
            <button type="submit" class="btn-primary" style="padding:1.2rem;background:#1565c0">Lançar no Caixa</button>
        </form>`);
    }

    const _open = Modals.open;
    Modals.open = async function (type, p1, p2, p3) {
        if (type === 'despesa') return openDespesa();
        if (type === 'despesa_parcelada') return openParcelada(p1);
        if (type === 'conta_variavel') return openConta(p1);
        if (type === 'lancar_conta_variavel') return openLancarConta(p1, p2);
        return _open.apply(Modals, arguments);
    };

    // ---------- AÇÕES ----------
    const DespesasExtra = window.DespesasExtra = {
        tab: 'ativo',
        recCache: {},

        onCat(val) {
            const desc = (document.getElementById('fd-desc') || {}).value || '';
            if (val === 'PARCELADO') return Modals.open('despesa_parcelada', desc);
            if (val === 'CONTA_VARIAVEL') return Modals.open('conta_variavel', desc);
            const fx = document.getElementById('fd-fixo-extra');
            if (fx) fx.style.display = val === 'Custos Fixos' ? 'block' : 'none';
        },

        previewParc() {
            const n = parseInt(document.getElementById('fp2-n').value) || 0;
            const v = parseFloat(document.getElementById('fp2-val').value) || 0;
            const el = document.getElementById('fp2-preview');
            if (el) el.textContent = `Total: ${U.money(n * v)} (${n}x de ${U.money(v)})`;
        },

        async createDespesa(e) {
            e.preventDefault();
            const btn = e.target.querySelector('button[type="submit"]'); btn.disabled = true;
            try {
                const desc = document.getElementById('fd-desc').value.trim();
                const cat = document.getElementById('fd-cat').value;
                const val = parseFloat(document.getElementById('fd-val').value);
                if (!(val > 0)) throw new Error('Valor inválido.');
                if (cat === 'Custos Fixos') {
                    const start = document.getElementById('fd-date').value || U.iso(new Date());
                    const { error } = await db.from('despesas_recorrentes').insert({
                        kind: 'fixo', description: desc, amount: val, start_date: start,
                        created_by: App.user.id, created_by_name: App.user.name
                    });
                    if (error) throw error;
                    const rs = await Recurring.sync();
                    if (rs && rs.error) UI.toast('Cadastrado, mas falhou ao lançar no caixa: ' + rs.error, 'error');
                    else UI.toast('Custo fixo mensal cadastrado! Repetirá todo mês.');
                } else {
                    const { error } = await db.from('despesas').insert({ description: desc, amount: val, category: cat, date: new Date().toISOString() });
                    if (error) throw error;
                    UI.toast('Saída manual registrada!');
                }
                Modals.close(); Render.despesas();
            } catch (err) { UI.toast('Erro: ' + (err.message || err), 'error'); btn.disabled = false; }
        },

        async saveParcelado(e) {
            e.preventDefault();
            const btn = e.target.querySelector('button[type="submit"]'); btn.disabled = true;
            try {
                const n = parseInt(document.getElementById('fp2-n').value);
                const val = parseFloat(document.getElementById('fp2-val').value);
                if (!(n >= 2) || !(val > 0)) throw new Error('Informe parcelas (mín. 2) e valor válidos.');
                const { error } = await db.from('despesas_recorrentes').insert({
                    kind: 'parcelado', description: document.getElementById('fp2-desc').value.trim(),
                    amount: val, installments: n, start_date: document.getElementById('fp2-date').value,
                    created_by: App.user.id, created_by_name: App.user.name
                });
                if (error) throw error;
                const rs = await Recurring.sync();
                const startDate = document.getElementById('fp2-date').value;
                Modals.close();
                if (rs && rs.error) UI.toast('Parcelamento salvo, mas falhou ao lançar no caixa: ' + rs.error, 'error');
                else if (startDate > U.iso(new Date())) UI.toast(`Parcelamento salvo. A 1ª parcela entra no caixa em ${fd(startDate)}.`);
                else UI.toast(`Parcelamento registrado: ${n}x de ${U.money(val)}. 1ª parcela já lançada no caixa.`);
                Render.despesas();
            } catch (err) { UI.toast('Erro: ' + (err.message || err), 'error'); btn.disabled = false; }
        },

        async saveConta(e) {
            e.preventDefault();
            const btn = e.target.querySelector('button[type="submit"]'); btn.disabled = true;
            try {
                const name = document.getElementById('fc2-desc').value.trim();
                const val = parseFloat(document.getElementById('fc2-val').value) || 0;
                const { data: rec, error } = await db.from('despesas_recorrentes').insert({
                    kind: 'variavel', description: name, start_date: U.iso(new Date()),
                    created_by: App.user.id, created_by_name: App.user.name
                }).select().single();
                if (error) throw error;
                if (val > 0) await this._insertConta(rec.id, name, curMonth(), val);
                Modals.close(); UI.toast('Conta de consumo cadastrada!'); Render.despesas();
            } catch (err) { UI.toast('Erro: ' + (err.message || err), 'error'); btn.disabled = false; }
        },

        async _insertConta(recId, name, month, val) {
            const isCur = month === curMonth();
            const dateStr = isCur ? new Date().toISOString() : `${Recurring.addMonths(month + '-01', 0, 31)}T12:00:00Z`;
            const { error } = await db.from('despesas').insert({
                description: `${name} (${month.slice(5, 7)}/${month.slice(0, 4)})`,
                amount: val, category: CAT_CONTA, date: dateStr, recurring_id: recId, ref: month
            });
            if (error) throw error;
        },

        async lancarConta(e, id) {
            e.preventDefault();
            const btn = e.target.querySelector('button[type="submit"]'); btn.disabled = true;
            try {
                const month = document.getElementById('fl-mes').value;
                const val = parseFloat(document.getElementById('fl-val').value);
                const rec = this.recCache[id];
                if (!month || !(val > 0)) throw new Error('Informe mês e valor.');
                await this._insertConta(id, rec ? rec.description : 'Conta', month, val);
                Modals.close(); UI.toast('Fatura lançada no Fluxo de Caixa!');
                if (App.view === 'gerenciar-despesas') Render['gerenciar-despesas'](); else Render.despesas();
            } catch (err) {
                const dup = err && (err.code === '23505' || /duplicate|unique/i.test(err.message || ''));
                UI.toast(dup ? 'Já existe lançamento desta conta para esse mês.' : 'Erro: ' + (err.message || err), 'error');
                btn.disabled = false;
            }
        },

        cancel(id) {
            if (App.role !== 'owner') return UI.toast('Apenas o administrador pode cancelar.', 'error');
            const r = this.recCache[id]; if (!r) return;
            UI.confirm(`Cancelar <b>${esc(r.description)}</b>?<br><small style="display:block;margin-top:10px">Novas cobranças deixam de ser lançadas. Tudo que já foi debitado até hoje <b>continua</b> no Fluxo de Caixa, relatórios e histórico.</small>`, async () => {
                UI.showLoading('Cancelando...');
                try {
                    await Recurring.sync(); // garante que o que já venceu fique registrado
                    const { error } = await db.from('despesas_recorrentes').update({
                        status: 'cancelado', cancelled_at: new Date().toISOString(), cancelled_by_name: App.user.name
                    }).eq('id', id);
                    if (error) throw error;
                    UI.toast('Despesa cancelada. O histórico foi mantido.');
                    Render['gerenciar-despesas']();
                } catch (err) { UI.toast('Erro: ' + (err.message || err), 'error'); }
                finally { UI.hideLoading(); }
            });
        },

        async syncNow() {
            UI.showLoading('Sincronizando...');
            const r = await Recurring.sync();
            UI.hideLoading();
            if (r && r.error) UI.toast('Erro ao sincronizar: ' + r.error, 'error');
            else UI.toast(r && r.inserted ? `${r.inserted} lançamento(s) enviados ao Fluxo de Caixa.` : 'Tudo já está lançado no caixa.');
            Render['gerenciar-despesas']();
        },

        despCat: '',
        extFilter: '',
        setDespCat(c) { this.despCat = (this.despCat === c) ? '' : c; Render.despesas(); },
        setExtFilter(v) { this.extFilter = v; Render['resumo-financeiro'](); },

        setTab(t) { this.tab = t; Render['gerenciar-despesas'](); }
    };

    // ---------- TELA: DESPESAS (totais com as novas categorias) ----------
    Render.despesas = async function () {
        try {
            await Recurring.sync();
            const effRange = await U.getEffectiveRange();
            const { data, error } = await db.from('despesas').select('*')
                .gte('date', effRange.start + 'T00:00:00Z').lte('date', effRange.end + 'T23:59:59Z');
            if (error) throw error;

            const totais = { 'Custos Fixos': 0, [CAT_PARC]: 0, [CAT_CONTA]: 0, 'Comissões': 0, 'Pessoal/Pagamentos': 0, 'Custos Variáveis': 0 };
            const colors = { 'Custos Fixos': '#d32f2f', [CAT_PARC]: '#8e24aa', [CAT_CONTA]: '#1565c0', 'Comissões': '#cd7f32', 'Pessoal/Pagamentos': '#5e35b1', 'Custos Variáveis': '#e65100' };
            const labels = { 'Custos Fixos': 'Custos Fixos', [CAT_PARC]: 'Parcelados', [CAT_CONTA]: 'Água/Energia/etc', 'Comissões': 'Comissões Autom.', 'Pessoal/Pagamentos': 'Pessoal/Equipe', 'Custos Variáveis': 'Variáveis/Insumos' };
            const only = [];
            (data || []).forEach(d => {
                if (App.inflowCategories.includes(d.category)) return;
                only.push(d);
                const a = Number(d.amount) || 0;
                if (totais[d.category] !== undefined) totais[d.category] += a; else totais['Custos Variáveis'] += a;
            });
            only.sort((a, b) => new Date(b.date) - new Date(a.date));

            // Aviso de contas de consumo pendentes no mês
            let alertHtml = '';
            try {
                const { data: vars } = await db.from('despesas_recorrentes').select('id,description').eq('kind', 'variavel').eq('status', 'ativo');
                if (vars && vars.length) {
                    const { data: done } = await db.from('despesas').select('recurring_id').eq('ref', curMonth()).in('recurring_id', vars.map(v => v.id));
                    const doneIds = new Set((done || []).map(x => x.recurring_id));
                    const pend = vars.filter(v => !doneIds.has(v.id));
                    if (pend.length) alertHtml = `<div class="rec-alert"><i class="ph ph-warning"></i> Faturas pendentes neste mês: <b>${pend.map(p => esc(p.description)).join(', ')}</b>. ${App.role === 'owner' ? 'Lance em <b>Gerenciar Despesas Manuais</b>.' : ''}</div>`;
                }
            } catch (e) { /* tabela ainda não criada */ }
            const top = document.getElementById('despesas-extra-top');
            if (top) top.innerHTML = alertHtml;

            const selCat = DespesasExtra.despCat || '';
            const catOf = d => totais[d.category] !== undefined ? d.category : 'Custos Variáveis';
            const shown = selCat ? only.filter(d => catOf(d) === selCat) : only;
            const cardsHtml = Object.keys(totais).map(k => `<div class="card" onclick="DespesasExtra.setDespCat('${k}')" style="cursor:pointer;padding:1rem;text-align:center;border-bottom:3px solid ${colors[k]};${selCat === k ? 'box-shadow:0 0 0 2px ' + colors[k] : ''}"><p style="font-size:.8rem">${labels[k]}</p><div class="val" style="color:${colors[k]};font-size:1.2rem">-${U.money(totais[k])}</div></div>`).join('');
            const list = document.getElementById('despesas-list');
            if (list) {
                list.innerHTML = `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-bottom:12px">${cardsHtml}</div>` +
                    `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;font-size:.85rem;color:var(--muted)"><span>${selCat ? `Mostrando só <b>${labels[selCat]}</b> (${shown.length})` : `Todos os lançamentos do período (${shown.length}) — toque num card para filtrar`}</span>${selCat ? `<button class="btn-secondary" style="width:auto;padding:.4rem .9rem;font-size:.8rem" onclick="DespesasExtra.setDespCat('')"><i class="ph ph-x"></i> Limpar filtro</button>` : ''}</div>` +
                    shown.map(d => {
                        const color = colors[d.category] || '#d32f2f';
                        return `<div class="card" style="display:flex;justify-content:space-between;align-items:center;border-left:4px solid ${color}"><div><h4>${esc(d.description)}</h4><p style="font-size:.8rem;color:var(--muted)">${esc(d.category)} • ${U.date(d.date)}</p></div><div class="val" style="color:${color}">-${U.money(d.amount)}</div></div>`;
                    }).join('');
            }
            const canvas = document.getElementById('chart-despesas');
            if (canvas) {
                if (App.charts.despesas) App.charts.despesas.destroy();
                const keys = Object.keys(totais);
                App.charts.despesas = new Chart(canvas, { type: 'pie', data: { labels: keys.map(k => labels[k]), datasets: [{ data: keys.map(k => totais[k]), backgroundColor: keys.map(k => colors[k]) }] } });
            }
        } catch (e) {
            console.error('Erro ao carregar despesas:', e);
            UI.toast('Erro ao carregar despesas: ' + e.message, 'error');
            const list = document.getElementById('despesas-list');
            if (list) list.innerHTML = '<p style="color:red;padding:20px;">Erro ao carregar dados.</p>';
        }
    };

    // ---------- TELA: GERENCIAR DESPESAS MANUAIS ----------
    Render['gerenciar-despesas'] = async function () {
        const cont = document.getElementById('gd-list'); if (!cont) return;
        if (App.role !== 'owner') { cont.innerHTML = '<p style="color:var(--muted);padding:2rem;text-align:center">Acesso restrito ao administrador.</p>'; return; }
        cont.innerHTML = '<p style="color:var(--muted);padding:1rem">Carregando...</p>';
        await Recurring.sync();
        const { data: recs, error } = await db.from('despesas_recorrentes').select('*').order('created_at', { ascending: false });
        if (error) {
            cont.innerHTML = `<div class="card" style="border-left:5px solid #d32f2f"><b style="color:#d32f2f">Tabela "despesas_recorrentes" não encontrada.</b><p style="color:var(--muted);font-size:.9rem">Execute o SQL <b>supabase_despesas_recorrentes.sql</b> no Supabase. Detalhe: ${esc(error.message)}</p></div>`;
            return;
        }
        const all = recs || [];
        DespesasExtra.recCache = {};
        all.forEach(r => DespesasExtra.recCache[r.id] = r);
        let lanc = [];
        if (all.length) {
            const { data } = await db.from('despesas').select('recurring_id, amount, date, ref, description').in('recurring_id', all.map(r => r.id)).order('date', { ascending: false });
            lanc = data || [];
        }
        const by = {};
        lanc.forEach(l => { (by[l.recurring_id] = by[l.recurring_id] || []).push(l); });
        const today = U.iso(new Date());
        const tab = DespesasExtra.tab;

        const ativos = all.filter(r => r.status === 'ativo');
        const totalDeb = lanc.reduce((a, l) => a + Number(l.amount), 0);
        const restante = ativos.filter(r => r.kind === 'parcelado').reduce((a, r) => a + Number(r.amount) * Math.max(0, r.installments - (by[r.id] || []).length), 0);
        document.getElementById('gd-resumo').innerHTML = `
            <div class="card"><h4>Despesas ativas</h4><div class="val" style="font-size:1.8rem;margin-top:10px">${ativos.length}</div></div>
            <div class="card" style="border-bottom:4px solid #d32f2f"><h4>Total já debitado (histórico)</h4><div class="val" style="color:#d32f2f;font-size:1.8rem;margin-top:10px">${U.money(totalDeb)}</div></div>
            <div class="card" style="border-bottom:4px solid #8e24aa"><h4>Parcelas a vencer</h4><div class="val" style="color:#8e24aa;font-size:1.8rem;margin-top:10px">${U.money(restante)}</div></div>`;

        const tabBtn = (id, label) => `<button class="btn-secondary" style="width:auto;padding:.6rem 1.2rem;border-radius:8px;${tab === id ? 'background:#f0f0f0' : 'background:transparent;border:1px solid transparent'}" onclick="DespesasExtra.setTab('${id}')">${label}</button>`;
        document.getElementById('gd-tabs').innerHTML = tabBtn('ativo', 'Ativas') + tabBtn('cancelado', 'Canceladas');

        const list = all.filter(r => r.status === tab);
        if (!list.length) { cont.innerHTML = `<p style="color:var(--muted);text-align:center;padding:2rem">Nenhuma despesa ${tab === 'ativo' ? 'ativa' : 'cancelada'}.</p>`; return; }

        cont.innerHTML = list.map(r => {
            const ls = by[r.id] || [];
            const sum = ls.reduce((a, l) => a + Number(l.amount), 0);
            const canc = r.status === 'cancelado';
            const names = { fixo: 'Custo fixo mensal', parcelado: 'Parcelado', variavel: 'Conta variável' };
            let info = '';
            if (r.kind === 'fixo') {
                const nd = Recurring.nextDue(r, today);
                info = `<p><b>${U.money(r.amount)}</b> por mês • desde ${fd(r.start_date)}</p>` + (!canc && nd ? `<p style="color:var(--muted);font-size:.85rem">Próxima cobrança: ${fd(nd)}</p>` : '');
            } else if (r.kind === 'parcelado') {
                const nd = Recurring.nextDue(r, today);
                const rest = r.installments - ls.length;
                info = `<p><b>${r.installments}x de ${U.money(r.amount)}</b> (total ${U.money(r.installments * r.amount)})</p>
                    <p style="font-size:.85rem;color:var(--muted)">Debitadas: ${ls.length}/${r.installments}` + (canc ? ` • ${rest} parcela(s) restante(s) canceladas` : (nd ? ` • próxima: ${fd(nd)}` : '')) + `</p>`;
            } else {
                const mesOk = ls.find(l => l.ref === curMonth());
                info = mesOk ? `<p style="color:#2e7d32"><i class="ph ph-check-circle"></i> Mês atual lançado: <b>${U.money(mesOk.amount)}</b></p>` : (canc ? '' : `<p style="color:#e65100"><i class="ph ph-warning"></i> Fatura do mês atual pendente</p>`);
            }
            const hist = ls.length ? `<details class="rec-hist"><summary>Histórico de lançamentos (${ls.length})</summary>${ls.map(l => `<div class="rec-hist-row"><span>${esc(l.description)}<br><small style="color:var(--muted)">${fd(l.date)}</small></span><b>-${U.money(l.amount)}</b></div>`).join('')}</details>` : '';
            const color = r.kind === 'parcelado' ? '#8e24aa' : (r.kind === 'variavel' ? '#1565c0' : '#d32f2f');
            const actions = canc ? `<p style="font-size:.8rem;color:#d32f2f;margin-top:8px">Cancelado em ${fd(r.cancelled_at)} por ${esc(r.cancelled_by_name || '-')}. O histórico acima continua contabilizado.</p>` : `
                <div style="display:flex;gap:10px;margin-top:12px;flex-wrap:wrap">
                    ${r.kind === 'variavel' ? `<button class="btn-primary" style="flex:1;min-width:140px;width:auto;padding:.8rem;background:#1565c0" onclick="Modals.open('lancar_conta_variavel','${r.id}','${esc(r.description).replace(/'/g, "\\'")}')"><i class="ph ph-plus-circle"></i> Lançar valor do mês</button>` : ''}
                    <button class="btn-secondary" style="flex:1;min-width:140px;width:auto;padding:.8rem;color:#d32f2f" onclick="DespesasExtra.cancel('${r.id}')"><i class="ph ph-x-circle"></i> Cancelar</button>
                </div>`;
            return `<div class="card" style="border-left:5px solid ${canc ? '#999' : color};opacity:${canc ? .75 : 1}">
                <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap">
                    <div><h4 style="font-size:1.15rem">${esc(r.description)}</h4><span class="rec-badge rec-${r.kind}">${names[r.kind]}</span>${canc ? ' <span class="rec-badge" style="background:#eee;color:#666">Cancelado</span>' : ''}</div>
                    <div style="text-align:right"><span style="font-size:.75rem;color:var(--muted)">Já debitado</span><div class="val" style="color:${color};font-size:1.4rem">-${U.money(sum)}</div></div>
                </div>
                <div style="margin-top:8px">${info}</div>${hist}${actions}</div>`;
        }).join('');
    };

    // ---------- TELA: FLUXO DE CAIXA COM FILTRO POR DIA / INTERVALO ----------
    DespesasExtra.fluxo = null; // { start, end } ou null = quinzena inteira

    DespesasExtra.fluxoApply = function () {
        const s = document.getElementById('fc-start').value;
        const e = document.getElementById('fc-end').value;
        if (!s || !e) return UI.toast('Informe as datas.', 'error');
        if (s > e) return UI.toast('A data inicial não pode ser maior que a final.', 'error');
        this.fluxo = { start: s, end: e };
        Render['resumo-financeiro']();
    };
    DespesasExtra.fluxoClear = function () { this.fluxo = null; Render['resumo-financeiro'](); };
    DespesasExtra.fluxoQuick = async function (kind) {
        const eff = await U.getEffectiveRange();
        const clamp = d => d < eff.start ? eff.start : (d > eff.end ? eff.end : d);
        const t = new Date();
        const iso = off => { const d = new Date(t); d.setDate(d.getDate() + off); return U.iso(d); };
        if (kind === 'quinzena') this.fluxo = null;
        else if (kind === 'hoje') this.fluxo = { start: clamp(iso(0)), end: clamp(iso(0)) };
        else if (kind === 'ontem') this.fluxo = { start: clamp(iso(-1)), end: clamp(iso(-1)) };
        else if (kind === '7dias') this.fluxo = { start: clamp(iso(-6)), end: clamp(iso(0)) };
        Render['resumo-financeiro']();
    };

    Render['resumo-financeiro'] = async function () {
        await Recurring.sync();
        try { await Periods.renderCurrentPeriodVisual(); } catch (e) { console.warn('Falha ao carregar status do período, continuando...'); }

        const rc = document.getElementById('resumo-cards');
        if (rc && !document.getElementById('btn-add-receita-wrapper')) {
            const w = document.createElement('div'); w.id = 'btn-add-receita-wrapper';
            w.style = 'margin-bottom:15px; display:flex; justify-content: flex-end;';
            w.innerHTML = `<button class="btn-primary" style="background:#2e7d32; width:auto;" onclick="Modals.open('nova_receita')"><i class="ph ph-plus-circle"></i> Lançar Receita/Entrada Manual</button>`;
            rc.parentNode.insertBefore(w, rc);
        }

        try {
            const eff = await U.getEffectiveRange();
            // Intervalo efetivo do filtro (sempre dentro da quinzena vigente)
            let fs = eff.start, fe = eff.end, active = false;
            const F = DespesasExtra.fluxo;
            if (F) {
                fs = F.start < eff.start ? eff.start : F.start;
                fe = F.end > eff.end ? eff.end : F.end;
                if (fs > fe) { DespesasExtra.fluxo = null; fs = eff.start; fe = eff.end; }
                else active = (fs !== eff.start || fe !== eff.end);
            }
            const i1 = document.getElementById('fc-start'), i2 = document.getElementById('fc-end');
            if (i1 && i2) {
                i1.min = i2.min = eff.start; i1.max = i2.max = eff.end;
                i1.value = fs; i2.value = fe;
            }
            const info = document.getElementById('fc-info');
            if (info) info.innerHTML = active
                ? `<span style="color:var(--primary-dark);font-weight:700"><i class="ph ph-funnel"></i> Filtrando de ${fd(fs)} até ${fd(fe)}</span> <span style="color:var(--muted)">(quinzena: ${fd(eff.start)} a ${fd(eff.end)})</span>`
                : `<span style="color:var(--muted)"><i class="ph ph-calendar"></i> Exibindo a quinzena inteira: ${fd(eff.start)} a ${fd(eff.end)}</span>`;

            // Com filtro ativo usa o horário local (um dia vai de 00:00 a 23:59 de Brasília)
            const lo = active ? new Date(fs + 'T00:00:00').toISOString() : fs + 'T00:00:00Z';
            const hi = active ? new Date(fe + 'T23:59:59.999').toISOString() : fe + 'T23:59:59Z';
            const { data: desp, error } = await db.from('despesas').select('*').gte('date', lo).lte('date', hi);
            if (error) throw error;

            const { extrato, totalIn, totalOut } = U.buildExtrato(desp || []);
            const lucro = totalIn - totalOut;
            const tag = active ? ' <small style="font-weight:400;color:var(--muted)">(filtro)</small>' : '';

            if (rc) {
                rc.innerHTML = `
                <div class="card" style="border-bottom:4px solid #2e7d32"><h4>Faturamento (Pago)${tag}</h4><div class="val" style="color:#2e7d32; font-size:1.8rem; margin-top:10px">${U.money(totalIn)}</div></div>
                <div class="card" style="border-bottom:4px solid #d32f2f"><h4>Custos & Comissões (Saídas)${tag}</h4><div class="val" style="color:#d32f2f; font-size:1.8rem; margin-top:10px">-${U.money(totalOut)}</div></div>
                <div class="card" style="background:${lucro >= 0 ? '#e8f5e9' : '#ffebee'}; border:1px solid ${lucro >= 0 ? '#c8e6c9' : '#ffcdd2'}"><h4 style="color:${lucro >= 0 ? '#2e7d32' : '#d32f2f'}">Resultado Líquido${tag}</h4><div class="val" style="color:${lucro >= 0 ? '#2e7d32' : '#d32f2f'}; font-size:2.2rem; margin-top:10px">${U.money(lucro)}</div></div>`;
                try {
                    const { data: vl } = await db.from('vales').select('amount').eq('status', 'ativo').gte('vale_date', fs).lte('vale_date', fe);
                    const totVales = (vl || []).reduce((a, v) => a + Number(v.amount), 0);
                    if (totVales > 0) rc.innerHTML += `<div class="card" style="border-bottom:4px solid #8e24aa"><h4>Vales pagos${active ? ' no filtro' : ' no período'}</h4><div class="val" style="color:#8e24aa; font-size:1.5rem; margin-top:10px">${U.money(totVales)}</div><p style="font-size:0.75rem; color:var(--muted); margin-top:6px">Adiantamentos já incluídos em "Comissões" (sem dupla contagem).</p></div>`;
                } catch (e) { console.warn('Vales no caixa:', e); }
            }

            const sub = { 'Pix': 0, 'Dinheiro': 0, 'Cartão Crédito': 0, 'Cartão Débito': 0 };
            (desp || []).forEach(d => { if (sub[d.category] !== undefined) sub[d.category] += Number(d.amount) || 0; });
            const payCards = document.getElementById('resumo-pagamentos-cards');
            if (payCards) payCards.innerHTML = `
                <div class="card" style="text-align:center"><i class="ph ph-qr-code" style="font-size:2rem; color:#00695c"></i><p style="margin-top:5px; font-weight:bold; color:var(--muted)">Pix</p><div class="val" style="font-size:1.2rem; color:#00695c">${U.money(sub['Pix'])}</div></div>
                <div class="card" style="text-align:center"><i class="ph ph-money" style="font-size:2rem; color:#2e7d32"></i><p style="margin-top:5px; font-weight:bold; color:var(--muted)">Dinheiro</p><div class="val" style="font-size:1.2rem; color:#2e7d32">${U.money(sub['Dinheiro'])}</div></div>
                <div class="card" style="text-align:center"><i class="ph ph-credit-card" style="font-size:2rem; color:#e65100"></i><p style="margin-top:5px; font-weight:bold; color:var(--muted)">Crédito</p><div class="val" style="font-size:1.2rem; color:#e65100">${U.money(sub['Cartão Crédito'])}</div></div>
                <div class="card" style="text-align:center"><i class="ph ph-credit-card" style="font-size:2rem; color:#1565c0"></i><p style="margin-top:5px; font-weight:bold; color:var(--muted)">Débito</p><div class="val" style="font-size:1.2rem; color:#1565c0">${U.money(sub['Cartão Débito'])}</div></div>`;

            const EXT = { entradas: i => i.type === 'in', saidas: i => i.type === 'out', parcelados: i => i.category === CAT_PARC, fixos: i => i.category === 'Custos Fixos', contas: i => i.category === CAT_CONTA, comissoes: i => i.category === 'Comissões' };
            const ef = DespesasExtra.extFilter || '';
            const exShown = ef && EXT[ef] ? extrato.filter(EXT[ef]) : extrato;
            const efEl = document.getElementById('fc-ext-filter'); if (efEl) efEl.value = ef;
            const extratoList = document.getElementById('extrato-list');
            if (extratoList) extratoList.innerHTML = exShown.length === 0
                ? `<p style="text-align:center; padding:1rem; color:var(--muted)">Sem movimentações ${active ? 'no intervalo filtrado' : 'neste período vigente'}.</p>`
                : exShown.map(i => `
                    <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #eee; padding:15px 0;">
                        <div style="flex:1">
                            <b style="color:${i.type === 'in' ? '#2e7d32' : '#d32f2f'}; font-size:0.75rem; text-transform:uppercase; letter-spacing:1px">${i.type === 'in' ? 'Recebimento' : 'Saída'} - ${i.category}</b>
                            <p style="margin-top:5px; font-weight:600; font-size:1.1rem">${U.formatDesc(i.desc)}</p>
                            <span style="font-size:0.8rem; color:var(--muted); display:inline-block; margin-top:5px;"><i class="ph ph-clock"></i> ${U.date(i.date)}</span>
                        </div>
                        <div style="text-align:right">
                            <span style="color:${i.type === 'in' ? '#2e7d32' : '#d32f2f'}; font-weight:bold; font-size:1.3rem; display:block">${i.type === 'in' ? '+' : '-'} ${U.money(i.val)}</span>
                            <span style="font-size:0.85rem; color:var(--muted); font-weight:bold">Caixa${active ? ' (no filtro)' : ''}: ${U.money(i.saldo)}</span>
                        </div>
                    </div>`).join('');
        } catch (e) {
            console.error('Erro crítico ao carregar financeiro:', e);
            UI.toast('Erro ao carregar dados financeiros: ' + e.message, 'error');
            if (rc) rc.innerHTML = '<p style="color:red; padding:20px;">Erro ao carregar dados. Verifique sua conexão ou tente novamente.</p>';
        }
    };

    // ---------- INTEGRAÇÃO COM O SISTEMA ----------
    Perm.adminViews.push('gerenciar-despesas');

    // Sincroniza lançamentos recorrentes antes de montar telas que leem o caixa
    ['relatorios', 'comissao'].forEach(k => {
        const orig = Render[k];
        Render[k] = async function () { await Recurring.sync(); return orig.apply(Render, arguments); };
    });

    const _success = Auth.success;
    Auth.success = function () { const r = _success.apply(Auth, arguments); Recurring.sync(); return r; };

    const _show = Nav.showView;
    Nav.showView = async function (id) {
        if (id === 'resumo-financeiro' && App.view !== 'resumo-financeiro') DespesasExtra.fluxo = null;
        const r = await _show.apply(Nav, arguments);
        if (App.view === 'gerenciar-despesas') { const t = document.getElementById('page-title'); if (t) t.textContent = 'Gerenciar Despesas Manuais'; }
        return r;
    };

    // Injeta tela, menu e botão (sem precisar editar o index.html)
    const vc = document.querySelector('.views-container');
    if (vc) vc.insertAdjacentHTML('beforeend', `
        <section id="view-gerenciar-despesas" class="view">
            <div style="display:flex;gap:15px;margin-bottom:1rem;align-items:center;flex-wrap:wrap">
                <button class="btn-secondary" style="width:auto;padding:.5rem 1rem" onclick="Nav.showView('despesas')"><i class="ph ph-arrow-left"></i> Voltar</button>
                <button class="btn-primary" style="width:auto;padding:.6rem 1.2rem" onclick="Modals.open('despesa')"><i class="ph ph-plus"></i> Nova Despesa</button>
                <button class="btn-secondary" style="width:auto;padding:.6rem 1.2rem" onclick="DespesasExtra.syncNow()"><i class="ph ph-arrows-clockwise"></i> Sincronizar com o caixa</button>
            </div>
            <p style="color:var(--muted);font-size:.9rem;margin-bottom:1rem"><i class="ph ph-info"></i> Cancelar interrompe as próximas cobranças. Tudo que já foi debitado permanece no Fluxo de Caixa e nos relatórios.</p>
            <div id="gd-resumo" class="data-grid" style="margin-bottom:1rem"></div>
            <div id="gd-tabs" style="display:flex;gap:10px;margin-bottom:15px;border-bottom:2px solid var(--border);padding-bottom:10px"></div>
            <div id="gd-list" class="data-list"></div>
        </section>`);

    const navDesp = document.querySelector('#main-sidebar .nav-link[data-view="despesas"]');
    if (navDesp) navDesp.insertAdjacentHTML('afterend', `<a href="#" class="nav-link nav-sub" data-view="gerenciar-despesas" data-perm="admin"><i class="ph ph-list-checks"></i> Gerenciar Despesas Manuais</a>`);

    const canvas = document.getElementById('chart-despesas');
    if (canvas) canvas.insertAdjacentHTML('beforebegin', `<div id="despesas-extra-top"></div>
        <button class="btn-secondary" data-perm="admin" style="width:auto;padding:.6rem 1.2rem;margin-bottom:1rem;border:1px solid var(--primary);color:var(--primary)" onclick="Nav.showView('gerenciar-despesas')"><i class="ph ph-list-checks"></i> Gerenciar Despesas Manuais</button>`);

    const exl = document.getElementById('extrato-list');
    if (exl) exl.insertAdjacentHTML('beforebegin', `
        <div style="margin-bottom:10px"><select id="fc-ext-filter" onchange="DespesasExtra.setExtFilter(this.value)" style="padding:.7rem;border-radius:8px;border:1px solid var(--border);width:100%">
            <option value="">Mostrar tudo no extrato</option><option value="entradas">Só entradas</option><option value="saidas">Só saídas</option>
            <option value="parcelados">Só parcelados</option><option value="fixos">Só custos fixos</option><option value="contas">Só contas de consumo (água/energia)</option><option value="comissoes">Só comissões</option>
        </select></div>`);
    const pv = document.getElementById('period-visual');
    if (pv) pv.insertAdjacentHTML('afterend', `
        <div id="fc-filter" class="card" style="margin-bottom:1rem;padding:1rem">
            <h4 style="margin-bottom:10px;color:var(--primary-dark)"><i class="ph ph-funnel"></i> Filtrar por dia ou intervalo</h4>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
                <button class="btn-secondary" style="width:auto;padding:.5rem .9rem;font-size:.85rem" onclick="DespesasExtra.fluxoQuick('hoje')">Hoje</button>
                <button class="btn-secondary" style="width:auto;padding:.5rem .9rem;font-size:.85rem" onclick="DespesasExtra.fluxoQuick('ontem')">Ontem</button>
                <button class="btn-secondary" style="width:auto;padding:.5rem .9rem;font-size:.85rem" onclick="DespesasExtra.fluxoQuick('7dias')">Últimos 7 dias</button>
                <button class="btn-secondary" style="width:auto;padding:.5rem .9rem;font-size:.85rem" onclick="DespesasExtra.fluxoQuick('quinzena')">Quinzena inteira</button>
            </div>
            <div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap">
                <div class="input-group" style="margin:0;flex:1;min-width:140px"><label>De</label><input type="date" id="fc-start"></div>
                <div class="input-group" style="margin:0;flex:1;min-width:140px"><label>Até</label><input type="date" id="fc-end"></div>
                <button class="btn-primary" style="width:auto;padding:.9rem 1.3rem" onclick="DespesasExtra.fluxoApply()"><i class="ph ph-magnifying-glass"></i> Filtrar</button>
            </div>
            <p style="font-size:.78rem;color:var(--muted);margin-top:8px">Para ver um único dia, coloque a mesma data em "De" e "Até".</p>
            <div id="fc-info" style="margin-top:8px;font-size:.85rem"></div>
        </div>`);
})();
