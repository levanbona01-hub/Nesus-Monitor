/**
 * Pi Monitor API v2.4.4 - OLDEST-FIRST HISTORY ENRICHMENT QUEUE
 * Bindings required: DB (D1), OWNER_ADMIN_KEY (Secret); PI_API_KEY (Secret), PI_APP_ID and PI_SANDBOX (Variables) for Pi platform/payment integration
 * Existing wallet/history data is preserved. A small additive table stores history-enrichment progress.
 */
const HORIZON = 'https://api.mainnet.minepi.com';
const PAGE_SIZE = 200;
const DEFAULT_LIMIT = 400;
const MAX_LIMIT = 100000;
const MAX_PAGES_PER_SYNC = 5;
const MAX_BATCH = 80;
// Retry transient Horizon failures with increasing delays so one bad old row
// cannot monopolize every Cron batch. Retries continue indefinitely, but back off.
const ENRICH_RETRY_SQL = `COALESCE(enrich_attempts,0)=0 OR enrich_last_attempt_at IS NULL OR
  (COALESCE(enrich_attempts,0)=1 AND enrich_last_attempt_at <= datetime('now','-1 minute')) OR
  (COALESCE(enrich_attempts,0)=2 AND enrich_last_attempt_at <= datetime('now','-5 minutes')) OR
  (COALESCE(enrich_attempts,0)=3 AND enrich_last_attempt_at <= datetime('now','-15 minutes')) OR
  (COALESCE(enrich_attempts,0)>=4 AND enrich_last_attempt_at <= datetime('now','-60 minutes'))`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: cors() });
    try {
      if (url.pathname === '/' && method === 'GET') return json({ success: true, service: 'Pi Monitoring API', version: '2.4.4', message: 'Worker is running. Use /api/health.' });
      if (url.pathname === '/api/public/config' && method === 'GET') {
        return json({success:true,piSandbox:String(env.PI_SANDBOX??'true').toLowerCase()==='true',piAppConfigured:Boolean(env.PI_APP_ID)});
      }
      // Public catalog: only active plans explicitly published by an administrator.
      if (url.pathname === '/api/public/plans' && method === 'GET') {
        await ensureMemberSchema(env);
        const r = await env.DB.prepare(`SELECT id,plan_code,plan_name,description,price_amount,price_currency,billing_period,
          wallet_limit,node_limit,history_limit,sync_cooldown_seconds,features_json
          FROM plans WHERE is_active=1 AND is_public=1 ORDER BY sort_order,id`).all();
        return json({success:true,plans:r.results||[]});
      }
      if (url.pathname === '/api/health' && method === 'GET') {
        const r = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
        return json({ success: true, version: '2.4.4', database: 'pi-monitoring-db', tables: (r.results || []).map(x => x.name) });
      }
      // Member authentication and self-service APIs. Wallet data is read from Pi Mainnet.
      if (url.pathname === '/api/member/session' && method === 'POST') {
        await ensureMemberSchema(env);
        const b = await readJson(request), identity = await verifyPiAccessToken(b.accessToken, env);
        if (!identity) return error('Phiên đăng nhập Pi không hợp lệ hoặc đã hết hạn.',401);
        await env.DB.prepare(`INSERT INTO members(pi_uid,username,role,status,created_at,last_login_at)
          VALUES(?,?,'member','active',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
          ON CONFLICT(pi_uid) DO UPDATE SET username=excluded.username,last_login_at=CURRENT_TIMESTAMP`)
          .bind(String(identity.uid),clean(identity.username,100)).run();
        const member=await env.DB.prepare('SELECT id,pi_uid,username,role,status FROM members WHERE pi_uid=?').bind(String(identity.uid)).first();
        if(!member || member.status!=='active') return error('Tài khoản thành viên đã bị khóa.',403);
        return json({success:true,member});
      }
      if (url.pathname.startsWith('/api/member/')) {
        await ensureMemberSchema(env);
        const memberAuth = await authenticateMember(request,env);
        if (memberAuth.error) return memberAuth.error;
        const member=memberAuth.member;
        if(member.status!=='active') return error('Tài khoản thành viên đã bị khóa.',403);
        if(url.pathname==='/api/member/me' && method==='GET'){
          const info=await env.DB.prepare(`SELECT m.id,m.plan_id,m.pi_uid,m.username,m.role,m.status,m.created_at,m.last_login_at,
            p.plan_code,p.plan_name,p.wallet_limit,p.history_limit,p.sync_cooldown_seconds,
            (SELECT COUNT(*) FROM wallets w WHERE w.member_id=m.id) AS wallet_count
            FROM members m LEFT JOIN plans p ON p.id=m.plan_id WHERE m.id=?`).bind(member.id).first();
          return json({success:true,member:info});
        }
        if(url.pathname==='/api/member/wallets' && method==='GET'){
          const r=await env.DB.prepare(`SELECT w.id,w.wallet_name,w.address,w.history_mode,w.history_limit,w.enabled,w.created_at,
            a.available_pi,a.locked_pi,a.lock_count,a.total_pi_assets,a.updated_at AS balance_updated_at,
            s.last_sync_at,s.last_success_at,s.last_error,s.sync_status,s.total_effects,s.scanned_effects,s.history_complete
            FROM wallets w LEFT JOIN wallet_accounts a ON a.wallet_id=w.id
            LEFT JOIN wallet_sync_state s ON s.wallet_id=w.id WHERE w.member_id=? ORDER BY w.id DESC`).bind(member.id).all();
          return json({success:true,wallets:r.results||[]});
        }
        if(url.pathname==='/api/member/wallets' && method==='POST'){
          const b=await readJson(request),name=clean(b.wallet_name,100),address=String(b.address||'').trim().toUpperCase();
          if(!name)return error('Vui lòng nhập tên ví.',400);
          if(!validAddress(address))return error('Địa chỉ ví Pi không hợp lệ.',400);
          const plan=await env.DB.prepare('SELECT wallet_limit,history_limit FROM plans WHERE id=(SELECT plan_id FROM members WHERE id=?)').bind(member.id).first();
          const limit=Math.max(0,Number(plan?.wallet_limit??1));
          const count=await env.DB.prepare('SELECT COUNT(*) AS n FROM wallets WHERE member_id=?').bind(member.id).first();
          if(Number(count?.n||0)>=limit)return error('Đã đạt giới hạn số ví của gói dịch vụ.',403);
          const mode=historyMode(b.history_mode),history=historyLimit(plan?.history_limit??DEFAULT_LIMIT);
          try{
            const r=await env.DB.prepare('INSERT INTO wallets(wallet_name,address,history_mode,history_limit,enabled,member_id,updated_at) VALUES(?,?,?, ?,1,?,CURRENT_TIMESTAMP)')
              .bind(name,address,mode,history,member.id).run();
            const id=r.meta.last_row_id;
            await env.DB.prepare(`INSERT INTO wallet_sync_state(wallet_id,history_mode,history_limit,sync_status,updated_at) VALUES(?,?,?,'pending',CURRENT_TIMESTAMP)`)
              .bind(id,mode,history).run();
            return json({success:true,wallet_id:id,message:'Đã thêm ví.'},201);
          }catch(e){if(/unique/i.test(String(e.message)))return error('Địa chỉ ví này đã được đăng ký.',409);throw e;}
        }
        const memberWallet=url.pathname.match(/^\/api\/member\/wallets\/(\d+)$/);
        if(memberWallet && method==='GET'){
          const id=Number(memberWallet[1]),wallet=await env.DB.prepare('SELECT * FROM wallets WHERE id=? AND member_id=?').bind(id,member.id).first();
          if(!wallet)return error('Không tìm thấy ví thuộc tài khoản này.',404);
          const [account,tokens,claimables,history,logs,syncState]=await Promise.all([
            env.DB.prepare('SELECT * FROM wallet_accounts WHERE wallet_id=?').bind(id).first(),
            env.DB.prepare('SELECT * FROM wallet_tokens WHERE wallet_id=? ORDER BY asset_type,asset_code').bind(id).all(),
            env.DB.prepare('SELECT * FROM wallet_claimables WHERE wallet_id=? ORDER BY unlock_at LIMIT 200').bind(id).all(),
            env.DB.prepare('SELECT id,time_vn,time_utc,change_type,effect_type,asset_amount,fee_stroops,from_address,to_address,memo,tx_hash,asset_type,asset_code,enrich_status FROM wallet_history WHERE wallet_id=? ORDER BY time_utc DESC,id DESC LIMIT 100').bind(id).all(),
            env.DB.prepare('SELECT id,status,duration_ms,detail,created_at FROM wallet_sync_logs WHERE wallet_id=? ORDER BY id DESC LIMIT 10').bind(id).all(),
            env.DB.prepare('SELECT * FROM wallet_sync_state WHERE wallet_id=?').bind(id).first()
          ]);
          return json({success:true,wallet,account:account||null,tokens:tokens.results||[],claimables:claimables.results||[],history:history.results||[],logs:logs.results||[],sync_state:syncState||null});
        }
        if(memberWallet && method==='PATCH'){
          const id=Number(memberWallet[1]),wallet=await env.DB.prepare('SELECT * FROM wallets WHERE id=? AND member_id=?').bind(id,member.id).first();
          if(!wallet)return error('Không tìm thấy ví thuộc tài khoản này.',404);
          const b=await readJson(request),name=b.wallet_name===undefined?wallet.wallet_name:clean(b.wallet_name,100);
          if(!name)return error('Tên ví không được để trống.',400);
          const enabled=b.enabled===undefined?wallet.enabled:(b.enabled?1:0);
          await env.DB.prepare('UPDATE wallets SET wallet_name=?,enabled=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND member_id=?').bind(name,enabled,id,member.id).run();
          return json({success:true,message:'Đã cập nhật ví.'});
        }
        if(url.pathname==='/api/member/sync' && method==='POST'){
          const plan=await env.DB.prepare(`SELECT p.plan_code,p.sync_cooldown_seconds,m.cooldown_override_seconds,m.last_sync_requested_at
            FROM members m LEFT JOIN plans p ON p.id=m.plan_id WHERE m.id=?`).bind(member.id).first();
          const defaults={FREE:60,BASIC:30,PREMIUM:15};
          const code=String(plan?.plan_code||'FREE').toUpperCase();
          const cooldown=Math.max(0,Math.min(86400,Number(plan?.cooldown_override_seconds??plan?.sync_cooldown_seconds??defaults[code]??60)));
          if(plan?.last_sync_requested_at){
            const last=Date.parse(plan.last_sync_requested_at.replace(' ','T')+'Z');
            const remain=Math.ceil((last+cooldown*1000-Date.now())/1000);
            if(remain>0)return error(`Vui lòng chờ ${remain} giây trước lần đồng bộ tiếp theo.`,429);
          }
          const walletsResult=await env.DB.prepare('SELECT * FROM wallets WHERE member_id=? ORDER BY id').bind(member.id).all();
          const owned=walletsResult.results||[];
          if(!owned.length)return error('Tài khoản chưa có ví.',400);
          const reservation=await env.DB.prepare("UPDATE members SET last_sync_requested_at=CURRENT_TIMESTAMP WHERE id=? AND (last_sync_requested_at IS NULL OR datetime(last_sync_requested_at,'+' || ? || ' seconds')<=CURRENT_TIMESTAMP)").bind(member.id,cooldown).run();
          if(!reservation.meta.changes)return error('Một yêu cầu đồng bộ khác vừa được gửi. Vui lòng chờ hết cooldown.',429);
          // One member action/request synchronizes every wallet owned by that member.
          const results=await Promise.all(owned.map(async wallet=>{
            try{return {wallet_id:wallet.id,wallet_name:wallet.wallet_name,success:true,result:await syncWallet(env,wallet)};}
            catch(e){return {wallet_id:wallet.id,wallet_name:wallet.wallet_name,success:false,error:String(e?.message||e)};}
          }));
          return json({success:true,message:'Đã xử lý đồng bộ toàn bộ ví của thành viên.',total:owned.length,succeeded:results.filter(x=>x.success).length,failed:results.filter(x=>!x.success).length,results});
        }
        return error('Không tìm thấy API thành viên.',404);
      }
      const auth = await authorizeAdmin(request, env); if (auth) return auth;
      // Admin APIs accept either the configured ADMIN_KEY or an active Pi-authenticated Admin account.
      await ensureMemberSchema(env);
      if(url.pathname==='/api/admin/members' && method==='GET'){
        const r=await env.DB.prepare(`SELECT m.id,m.pi_uid,m.username,m.role,m.status,m.created_at,m.last_login_at,
          p.plan_id,p.plan_code,p.plan_name,m.cooldown_override_seconds,
          (SELECT COUNT(*) FROM wallets w WHERE w.member_id=m.id) AS wallet_count
          FROM members m LEFT JOIN (SELECT p.*,p.id AS plan_id FROM plans p) p ON p.id=m.plan_id ORDER BY m.id DESC`).all();
        return json({success:true,members:r.results||[]});
      }
      const memberAdmin=url.pathname.match(/^\/api\/admin\/members\/(\d+)$/);
      if(memberAdmin && method==='PATCH'){
        const id=Number(memberAdmin[1]),old=await env.DB.prepare('SELECT * FROM members WHERE id=?').bind(id).first();
        if(!old)return error('Không tìm thấy thành viên.',404);
        const b=await readJson(request),role=['admin','member'].includes(b.role)?b.role:old.role;
        const status=['active','suspended'].includes(b.status)?b.status:old.status;
        const planId=b.plan_id===undefined?old.plan_id:(b.plan_id===null||b.plan_id===''?null:Number(b.plan_id));
        const cooldown=b.cooldown_override_seconds===undefined?old.cooldown_override_seconds:(b.cooldown_override_seconds===null||b.cooldown_override_seconds===''?null:Math.max(0,Math.min(86400,Math.floor(Number(b.cooldown_override_seconds)))));
        if(planId!==null&&!Number.isInteger(planId))return error('Gói dịch vụ không hợp lệ.',400);
        if(planId!==null&&!await env.DB.prepare('SELECT id FROM plans WHERE id=?').bind(planId).first())return error('Không tìm thấy gói dịch vụ.',404);
        await env.DB.prepare('UPDATE members SET role=?,status=?,plan_id=?,cooldown_override_seconds=? WHERE id=?').bind(role,status,planId,cooldown,id).run();
        return json({success:true,message:'Đã cập nhật thành viên.'});
      }
      if (url.pathname === '/api/admin/settings' && method === 'GET') {
        const r = await env.DB.prepare('SELECT setting_key,setting_value,updated_at FROM app_settings ORDER BY setting_key').all();
        return json({success:true,settings:r.results||[]});
      }
      if (url.pathname === '/api/admin/settings' && method === 'PATCH') {
        const b=await readJson(request), entries=Object.entries(b.settings||{});
        if(!entries.length) return error('Không có cài đặt nào để cập nhật.',400);
        if(entries.length>50) return error('Mỗi lần chỉ cập nhật tối đa 50 cài đặt.',400);
        const allowed=/^(app_name|default_history_limit|support_url)$/;
        const stmts=[];
        for(const [key,value] of entries){
          if(!allowed.test(key)) return error(`Không cho phép cập nhật khóa: ${key}`,400);
          const val=typeof value==='string'?value.slice(0,2000):JSON.stringify(value);
          stmts.push(env.DB.prepare(`INSERT INTO app_settings(setting_key,setting_value,updated_at) VALUES(?,?,CURRENT_TIMESTAMP) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=CURRENT_TIMESTAMP`).bind(key,String(val)));
        }
        await env.DB.batch(stmts);
        return json({success:true,message:'Đã cập nhật cấu hình nền tảng.'});
      }
      if (url.pathname === '/api/admin/plans' && method === 'GET') {
        const r=await env.DB.prepare('SELECT * FROM plans ORDER BY sort_order,id').all();
        return json({success:true,plans:r.results||[]});
      }
      if (url.pathname === '/api/admin/plans' && method === 'POST') {
        const b=await readJson(request), code=clean(b.plan_code,24).toUpperCase(), name=clean(b.plan_name,80);
        if(!/^[A-Z0-9_-]{2,24}$/.test(code)||!name) return error('Mã gói hoặc tên gói không hợp lệ.',400);
        const walletLimit=Math.max(0,Math.min(10000,Math.floor(Number(b.wallet_limit??1))));
        const nodeLimit=Math.max(0,Math.min(10000,Math.floor(Number(b.node_limit??0))));
        const historyLimitValue=Math.max(1,Math.min(1000000,Math.floor(Number(b.history_limit??400))));
        try{
          const r=await env.DB.prepare(`INSERT INTO plans(plan_code,plan_name,description,price_amount,price_currency,billing_period,wallet_limit,node_limit,history_limit,features_json,is_active,is_public,sort_order,updated_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)`).bind(code,name,clean(b.description,500),String(b.price_amount??'0'),clean(b.price_currency||'PI',8).toUpperCase(),['monthly','yearly','lifetime'].includes(b.billing_period)?b.billing_period:'monthly',walletLimit,nodeLimit,historyLimitValue,JSON.stringify(b.features||{}),b.is_active===false?0:1,b.is_public===false?0:1,Math.floor(Number(b.sort_order||0))).run();
          const cooldownDefault=code==='BASIC'?30:code==='PREMIUM'?15:60;
          const cooldownSeconds=Math.max(0,Math.min(86400,Math.floor(Number(b.sync_cooldown_seconds??cooldownDefault))));
          await env.DB.prepare('UPDATE plans SET sync_cooldown_seconds=? WHERE id=?').bind(cooldownSeconds,r.meta.last_row_id).run();
          return json({success:true,plan_id:r.meta.last_row_id,message:'Đã tạo gói dịch vụ.'},201);
        }catch(e){if(/unique/i.test(String(e.message)))return error('Mã gói đã tồn tại.',409);throw e;}
      }
      const planMatch=url.pathname.match(/^\/api\/admin\/plans\/(\d+)$/);
      if(planMatch && method==='PATCH'){
        const id=Number(planMatch[1]), old=await env.DB.prepare('SELECT * FROM plans WHERE id=?').bind(id).first();
        if(!old)return error('Không tìm thấy gói dịch vụ.',404);
        const b=await readJson(request);
        const n={plan_name:clean(b.plan_name??old.plan_name,80),description:clean(b.description??old.description,500),price_amount:String(b.price_amount??old.price_amount),price_currency:clean(b.price_currency??old.price_currency,8).toUpperCase(),billing_period:['monthly','yearly','lifetime'].includes(b.billing_period)?b.billing_period:old.billing_period,wallet_limit:b.wallet_limit===undefined?old.wallet_limit:Math.max(0,Math.min(10000,Math.floor(Number(b.wallet_limit)))),node_limit:b.node_limit===undefined?old.node_limit:Math.max(0,Math.min(10000,Math.floor(Number(b.node_limit)))),history_limit:b.history_limit===undefined?old.history_limit:Math.max(1,Math.min(1000000,Math.floor(Number(b.history_limit)))),features_json:b.features===undefined?old.features_json:JSON.stringify(b.features),is_active:b.is_active===undefined?old.is_active:(b.is_active?1:0),is_public:b.is_public===undefined?old.is_public:(b.is_public?1:0),sort_order:b.sort_order===undefined?old.sort_order:Math.floor(Number(b.sort_order))};
        await env.DB.prepare(`UPDATE plans SET plan_name=?,description=?,price_amount=?,price_currency=?,billing_period=?,wallet_limit=?,node_limit=?,history_limit=?,features_json=?,is_active=?,is_public=?,sort_order=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(n.plan_name,n.description,n.price_amount,n.price_currency,n.billing_period,n.wallet_limit,n.node_limit,n.history_limit,n.features_json,n.is_active,n.is_public,n.sort_order,id).run();
        if(b.sync_cooldown_seconds!==undefined)await env.DB.prepare('UPDATE plans SET sync_cooldown_seconds=? WHERE id=?').bind(Math.max(0,Math.min(86400,Math.floor(Number(b.sync_cooldown_seconds)))),id).run();
        return json({success:true,message:'Đã cập nhật gói dịch vụ.'});
      }
      if (url.pathname === '/api/admin/servers' && method === 'GET') {
        const r=await env.DB.prepare('SELECT * FROM servers ORDER BY server_type,priority,id').all();
        return json({success:true,servers:r.results||[]});
      }
      if (url.pathname === '/api/admin/servers' && method === 'POST') {
        const b=await readJson(request), code=clean(b.server_code,40), name=clean(b.server_name,100);
        if(!/^[A-Za-z0-9_-]{2,40}$/.test(code)||!name)return error('Mã máy chủ hoặc tên máy chủ không hợp lệ.',400);
        const type=['wallet','node','ledger','hybrid'].includes(b.server_type)?b.server_type:'wallet';
        try{
          const r=await env.DB.prepare(`INSERT INTO servers(server_code,server_name,server_type,endpoint_url,priority,status,config_json,updated_at)
            VALUES(?,?,?,?,?,'standby',?,CURRENT_TIMESTAMP)`).bind(code,name,type,clean(b.endpoint_url,500)||null,Math.floor(Number(b.priority||100)),JSON.stringify(b.config||{})).run();
          return json({success:true,server_id:r.meta.last_row_id,message:'Đã đăng ký máy chủ ở trạng thái chờ.'},201);
        }catch(e){if(/unique/i.test(String(e.message)))return error('Mã máy chủ đã tồn tại.',409);throw e;}
      }
      const serverMatch=url.pathname.match(/^\/api\/admin\/servers\/(\d+)$/);
      if(serverMatch && method==='PATCH'){
        const id=Number(serverMatch[1]), old=await env.DB.prepare('SELECT * FROM servers WHERE id=?').bind(id).first();
        if(!old)return error('Không tìm thấy máy chủ.',404);
        const b=await readJson(request), status=['active','standby','maintenance','disabled'].includes(b.status)?b.status:old.status;
        const priority=b.priority===undefined?old.priority:Math.floor(Number(b.priority));
        const name=clean(b.server_name??old.server_name,100);
        await env.DB.prepare('UPDATE servers SET server_name=?,priority=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').bind(name,priority,status,id).run();
        return json({success:true,message:'Đã cập nhật cấu hình máy chủ.'});
      }
      const walletOwnerMatch=url.pathname.match(/^\/api\/admin\/wallets\/(\d+)\/owner$/);
      if(walletOwnerMatch && method==='PATCH'){
        const id=Number(walletOwnerMatch[1]),b=await readJson(request);
        const wallet=await env.DB.prepare('SELECT id FROM wallets WHERE id=?').bind(id).first();
        if(!wallet)return error('Không tìm thấy ví.',404);
        const memberId=b.member_id===null||b.member_id===''?null:Number(b.member_id);
        if(memberId!==null&&(!Number.isInteger(memberId)||!await env.DB.prepare('SELECT id FROM members WHERE id=?').bind(memberId).first()))return error('Thành viên được chọn không hợp lệ.',400);
        await env.DB.prepare('UPDATE wallets SET member_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').bind(memberId,id).run();
        return json({success:true,message:'Đã cập nhật chủ sở hữu ví.'});
      }
      if (url.pathname === '/api/wallets' && method === 'GET') {
        const r = await env.DB.prepare(`SELECT w.id,w.wallet_name,w.address,w.history_mode,w.history_limit,w.enabled,w.member_id,w.created_at,w.updated_at,
          a.available_pi,a.locked_pi,a.lock_count,a.total_pi_assets,a.updated_at AS balance_updated_at,
          s.last_sync_at,s.last_success_at,s.last_error,s.sync_status,s.total_effects,s.scanned_effects,s.history_complete
          FROM wallets w LEFT JOIN wallet_accounts a ON a.wallet_id=w.id LEFT JOIN wallet_sync_state s ON s.wallet_id=w.id ORDER BY w.id DESC`).all();
        return json({ success: true, wallets: r.results || [] });
      }
      if (url.pathname === '/api/wallets' && method === 'POST') {
        const b = await readJson(request), name = clean(b.wallet_name, 100), address = String(b.address || '').trim().toUpperCase();
        const mode = historyMode(b.history_mode), limit = historyLimit(b.history_limit);
        if (!name) return error('Vui lòng nhập tên ví.', 400);
        if (!validAddress(address)) return error('Địa chỉ ví Pi không hợp lệ. Cần địa chỉ công khai bắt đầu bằng G và có 56 ký tự.', 400);
        try {
          const r = await env.DB.prepare(`INSERT INTO wallets(wallet_name,address,history_mode,history_limit,enabled,updated_at) VALUES(?,?,?,?,1,CURRENT_TIMESTAMP)`).bind(name,address,mode,limit).run();
          const id = r.meta.last_row_id;
          await env.DB.prepare(`INSERT INTO wallet_sync_state(wallet_id,history_mode,history_limit,sync_status,updated_at) VALUES(?,?,?,'pending',CURRENT_TIMESTAMP) ON CONFLICT(wallet_id) DO UPDATE SET history_mode=excluded.history_mode,history_limit=excluded.history_limit,updated_at=CURRENT_TIMESTAMP`).bind(id,mode,limit).run();
          return json({ success: true, message: 'Đã thêm ví.', wallet_id: id }, 201);
        } catch (e) { if (/unique/i.test(String(e.message))) return error('Địa chỉ ví này đã có trong danh sách.',409); throw e; }
      }
      const m = url.pathname.match(/^\/api\/wallets\/(\d+)(?:\/(sync|enrich-history))?$/);
      if (m) {
        const id = Number(m[1]), action = m[2] || '';
        const wallet = await env.DB.prepare('SELECT * FROM wallets WHERE id=?').bind(id).first();
        if (!wallet) return error('Không tìm thấy ví.',404);
        if (action === 'enrich-history' && method === 'POST') {
          const b = await readJson(request);
          const afterId = Math.max(0, Math.floor(Number(b.after_id || 0)));
          const limit = Math.max(1, Math.min(10, Math.floor(Number(b.limit || 5))));
          const result = await enrichHistoryRows(env, wallet, limit, afterId, 'newest');
          return json({ success:true, message:'Đã xử lý một nhóm lịch sử cũ; dữ liệu gốc được giữ nguyên.', result });
        }
        if (action === 'sync' && method === 'POST') {
          if (!wallet.enabled) return error('Ví đang tắt theo dõi. Hãy bật lại trước khi đồng bộ.',400);
          const result = await syncWallet(env,wallet);
          return json({ success:true,message:'Đã hoàn thành một lượt đồng bộ. Lịch sử có thể cần nhiều lượt để quét hết.',result });
        }
        if (!action && method === 'GET') {
          const requested = Math.floor(Number(url.searchParams.get('limit') || 100));
          const limit = Math.max(1, Math.min(200, Number.isFinite(requested) ? requested : 100));
          const [account,tokens,claimables,history,logs,syncState] = await Promise.all([
            env.DB.prepare('SELECT * FROM wallet_accounts WHERE wallet_id=?').bind(id).first(),
            env.DB.prepare('SELECT * FROM wallet_tokens WHERE wallet_id=? ORDER BY asset_type,asset_code').bind(id).all(),
            env.DB.prepare('SELECT * FROM wallet_claimables WHERE wallet_id=? ORDER BY unlock_at LIMIT 200').bind(id).all(),
            env.DB.prepare('SELECT id,time_vn,time_utc,change_type,effect_type,asset_amount,fee_stroops,from_address,to_address,source_account,ledger,memo_type,memo,tx_hash,effect_id,asset_type,asset_code,asset_issuer,paging_token,enrich_status,enrich_attempts FROM wallet_history WHERE wallet_id=? ORDER BY time_utc DESC,id DESC LIMIT ?').bind(id,limit).all(),
            env.DB.prepare('SELECT id,run_id,history_mode,history_limit,status,duration_ms,detail,created_at FROM wallet_sync_logs WHERE wallet_id=? ORDER BY id DESC LIMIT 20').bind(id).all(),
            env.DB.prepare('SELECT * FROM wallet_sync_state WHERE wallet_id=?').bind(id).first()
          ]);
          return json({success:true,wallet,account:account||null,sync_state:syncState||null,tokens:tokens.results||[],claimables:claimables.results||[],history:history.results||[],logs:logs.results||[],history_limit:limit});
        }
        if (!action && method === 'PATCH') {
          const b = await readJson(request), name = b.wallet_name === undefined ? wallet.wallet_name : clean(b.wallet_name,100);
          if (!name) return error('Tên ví không được để trống.',400);
          if (b.address !== undefined && String(b.address).trim().toUpperCase() !== wallet.address) return error('Không hỗ trợ sửa địa chỉ ví hiện có để tránh làm lệch dữ liệu lịch sử. Hãy thêm ví mới nếu cần.',400);
          const mode = b.history_mode === undefined ? wallet.history_mode : historyMode(b.history_mode);
          const limit = b.history_limit === undefined ? wallet.history_limit : historyLimit(b.history_limit);
          const enabled = b.enabled === undefined ? wallet.enabled : (b.enabled ? 1 : 0);
          await env.DB.prepare('UPDATE wallets SET wallet_name=?,history_mode=?,history_limit=?,enabled=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').bind(name,mode,limit,enabled,id).run();
          await env.DB.prepare(`INSERT INTO wallet_sync_state(wallet_id,history_mode,history_limit,sync_status,updated_at) VALUES(?,?,?,'pending',CURRENT_TIMESTAMP) ON CONFLICT(wallet_id) DO UPDATE SET history_mode=excluded.history_mode,history_limit=excluded.history_limit,updated_at=CURRENT_TIMESTAMP`).bind(id,mode,limit).run();
          return json({success:true,message:'Đã cập nhật thông tin ví.'});
        }
        if (!action && method === 'DELETE') {
          return error('Xóa cứng ví đã bị vô hiệu hóa để bảo toàn Wallet và toàn bộ lịch sử. Hãy tắt theo dõi ví thay vì xóa.',405);
        }
      }
      return error('Không tìm thấy API endpoint.',404);
    } catch(e) { return error(String(e?.message || e || 'Unknown error'),500); }
  },
  // Cron Trigger: process one bounded batch per invocation. Errors are surfaced
  // to Cloudflare instead of being silently swallowed by waitUntil().
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runScheduledEnrichment(env).catch(error => {
      console.error('[PiMonitor Cron] scheduled enrichment failed', {
        message: String(error?.message || error || 'Unknown error')
      });
      throw error;
    }));
  }
};

async function runScheduledEnrichment(env) {
  const started = Date.now();
  let wallet = null;
  try {
    await ensureEnrichState(env);

    // Count all incomplete rows separately from rows that still have the
    // original Effect payload needed to query Horizon. This makes a no-op run
    // explainable and prevents missing source payloads from being invisible.
    const stats = await env.DB.prepare(`SELECT
        COUNT(*) AS incomplete_total,
        SUM(CASE WHEN COALESCE(h.effect_operation_transaction_json,'')<>'' AND (${ENRICH_RETRY_SQL.replaceAll('enrich_attempts','h.enrich_attempts').replaceAll('enrich_last_attempt_at','h.enrich_last_attempt_at')}) THEN 1 ELSE 0 END) AS eligible_total,
        SUM(CASE WHEN COALESCE(h.effect_operation_transaction_json,'')='' THEN 1 ELSE 0 END) AS missing_source_total
      FROM wallet_history h
      INNER JOIN wallets w ON w.id=h.wallet_id
      WHERE w.enabled=1 AND (
        COALESCE(h.tx_hash,'')='' OR COALESCE(h.ledger,0)<=0 OR
        ((COALESCE(h.from_address,'')='' OR COALESCE(h.to_address,'')='')
          AND COALESCE(h.enrich_status,'')<>'address_unavailable')
      )`).first();

    const incompleteTotal = Number(stats?.incomplete_total || 0);
    const eligibleTotal = Number(stats?.eligible_total || 0);
    const missingSourceTotal = Number(stats?.missing_source_total || 0);

    if (eligibleTotal === 0) {
      const outcome = {
        outcome: incompleteTotal === 0 ? 'nothing_to_enrich' : (missingSourceTotal >= incompleteTotal ? 'missing_source_payload' : 'waiting_for_retry'),
        incomplete_total: incompleteTotal,
        eligible_total: eligibleTotal,
        missing_source_total: missingSourceTotal,
        duration_ms: Date.now() - started
      };
      console.info('[PiMonitor Cron] no history batch required', outcome);
      return outcome;
    }

    // Rotate fairly: the wallet least recently processed gets the next batch.
    wallet = await env.DB.prepare(`SELECT w.* FROM wallets w
      WHERE w.enabled=1 AND EXISTS (
        SELECT 1 FROM wallet_history h WHERE h.wallet_id=w.id
        AND COALESCE(h.effect_operation_transaction_json,'')<>''
        AND (
          COALESCE(h.tx_hash,'')='' OR COALESCE(h.ledger,0)<=0 OR
        ((COALESCE(h.from_address,'')='' OR COALESCE(h.to_address,'')='')
          AND COALESCE(h.enrich_status,'')<>'address_unavailable')
        ) AND (${ENRICH_RETRY_SQL.replaceAll('enrich_attempts','h.enrich_attempts').replaceAll('enrich_last_attempt_at','h.enrich_last_attempt_at')})
      )
      ORDER BY COALESCE((SELECT s.updated_at FROM wallet_history_enrich_state s WHERE s.wallet_id=w.id),'') ASC, w.id ASC
      LIMIT 1`).first();

    if (!wallet) {
      // Defensive consistency check: eligibleTotal was positive, so this
      // branch should be unreachable unless the wallet changed concurrently.
      console.warn('[PiMonitor Cron] eligible rows disappeared before selection', {
        eligible_total: eligibleTotal,
        duration_ms: Date.now() - started
      });
      return { outcome: 'eligible_rows_changed', eligible_total: eligibleTotal };
    }

    const result = await enrichHistoryRows(env, wallet, 10, null);
    const duration = Date.now() - started;
    const status = Number(result.failed || 0) > 0 ? 'failed' : 'success';
    const detail = `Tự động bổ sung lịch sử (v2.4.4 - oldest-first): cập nhật ${result.updated}/${result.processed}; lỗi ${result.failed}; bản ghi bổ sung một phần ${Math.max(0,(result.errors||[]).length-result.failed)}; còn thiếu nguồn ${missingSourceTotal}. ${result.errors?.length ? JSON.stringify(result.errors.slice(0,5)) : ''}`;
    await env.DB.prepare(`INSERT INTO wallet_sync_logs(run_id,wallet_id,wallet_name,wallet_address,history_mode,history_limit,status,duration_ms,detail)
      VALUES(?,?,?,?,?,?,?,?,?)`)
      .bind(crypto.randomUUID(), wallet.id, wallet.wallet_name, wallet.address, wallet.history_mode, wallet.history_limit, status, duration, detail).run();

    const outcome = {
      outcome: status === 'success' ? 'batch_processed' : 'batch_has_errors',
      wallet_id: wallet.id,
      processed: result.processed,
      updated: result.updated,
      failed: result.failed,
      incomplete_total: incompleteTotal,
      eligible_total: eligibleTotal,
      missing_source_total: missingSourceTotal,
      duration_ms: duration
    };
    console.info('[PiMonitor Cron] enrichment result', outcome);
    return { ...outcome, errors: result.errors };
  } catch (error) {
    const message = String(error?.message || error || 'Unknown error').slice(0, 1500);
    if (wallet) {
      try {
        await env.DB.prepare(`INSERT INTO wallet_sync_logs(run_id,wallet_id,wallet_name,wallet_address,history_mode,history_limit,status,duration_ms,detail)
          VALUES(?,?,?,?,?,?,'failed',?,?)`)
          .bind(crypto.randomUUID(), wallet.id, wallet.wallet_name, wallet.address, wallet.history_mode, wallet.history_limit, Date.now() - started, `Cron bổ sung lịch sử thất bại: ${message}`).run();
      } catch (logError) {
        console.error('[PiMonitor Cron] could not persist failure log', String(logError?.message || logError));
      }
    }
    console.error('[PiMonitor Cron] execution error', { message, duration_ms: Date.now() - started });
    throw error;
  }
}

async function syncWallet(env,wallet) {
  const id=wallet.id, started=Date.now(), runId=crypto.randomUUID();
  await env.DB.prepare(`INSERT INTO wallet_sync_state(wallet_id,history_mode,history_limit,sync_status,last_sync_at,last_error,updated_at)
    VALUES(?,?,?,'running',CURRENT_TIMESTAMP,NULL,CURRENT_TIMESTAMP)
        ON CONFLICT(wallet_id) DO UPDATE SET sync_status='running',last_sync_at=CURRENT_TIMESTAMP,last_error=NULL,updated_at=CURRENT_TIMESTAMP`).bind(id,wallet.history_mode,wallet.history_limit).run();
  try {
    const account=await horizon(`/accounts/${encodeURIComponent(wallet.address)}`);
    if (!Array.isArray(account?.balances)) throw new Error('Pi Horizon không trả về account/balances hợp lệ.');
    const claimables=await horizonRecords(`/claimable_balances?claimant=${encodeURIComponent(wallet.address)}&limit=${PAGE_SIZE}&order=asc`, 20);
    const native=account.balances.find(x=>x.asset_type==='native');
    const available=Number(native?.balance||0);
    const locked=claimables.filter(x=>x.asset_type==='native').reduce((s,x)=>s+Number(x.amount||0),0);
    const total=available+locked;
    const now=new Date().toISOString();

    await env.DB.prepare(`INSERT INTO wallet_accounts(wallet_id,public_key,available_pi,locked_pi,lock_count,total_pi_assets,sequence,subentry_count,thresholds_json,signers_json,flags_json,updated_at,account_json)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(wallet_id) DO UPDATE SET public_key=excluded.public_key,available_pi=excluded.available_pi,locked_pi=excluded.locked_pi,lock_count=excluded.lock_count,total_pi_assets=excluded.total_pi_assets,sequence=excluded.sequence,subentry_count=excluded.subentry_count,thresholds_json=excluded.thresholds_json,signers_json=excluded.signers_json,flags_json=excluded.flags_json,updated_at=excluded.updated_at,account_json=excluded.account_json`)
      .bind(id,wallet.address,available,locked,claimables.length,total,String(account.sequence||''),Number(account.subentry_count||0),j(account.thresholds),j(account.signers),j(account.flags||{}),now,j(account)).run();

    await env.DB.prepare('DELETE FROM wallet_tokens WHERE wallet_id=?').bind(id).run();
    let batch=[];
    for (const b of account.balances) {
      const type=String(b.asset_type||'');
      const code=type==='native'?'PI':String(b.asset_code||'');
      const issuer=type==='native'?'':String(b.asset_issuer||'');
      const amount=Number(b.balance||0);
      const selling=Number(b.selling_liabilities||0);
      const buying=Number(b.buying_liabilities||0);
      batch.push(env.DB.prepare(`INSERT INTO wallet_tokens(wallet_id,display_name,asset_type,asset_code,asset_issuer,total_balance,selling_liabilities,available_balance,buying_liabilities,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(id,type==='native'?'Pi Network (PI)':code,type,code,issuer,amount,selling,amount-selling,buying,now));
      if(batch.length>=MAX_BATCH){await env.DB.batch(batch);batch=[];}
    }
    if(batch.length) await env.DB.batch(batch);

    await env.DB.prepare('DELETE FROM wallet_claimables WHERE wallet_id=?').bind(id).run();
    batch=[];
    for(const c of claimables){
      const predicates=(c.claimants||[]).map(x=>x.predicate).filter(Boolean);
      batch.push(env.DB.prepare(`INSERT INTO wallet_claimables(wallet_id,balance_id,amount,sponsor,predicate_json,unlock_at,last_modified_ledger,last_modified_at,asset_type,asset_code,asset_issuer,claimable_json,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(id,String(c.id||''),Number(c.amount||0),String(c.sponsor||''),j(predicates),unlockAt(predicates),Number(c.last_modified_ledger||0),String(c.last_modified_time||''),String(c.asset_type||''),String(c.asset_code||''),String(c.asset_issuer||''),j(c),now));
      if(batch.length>=MAX_BATCH){await env.DB.batch(batch);batch=[];}
    }
    if(batch.length) await env.DB.batch(batch);

    await env.DB.prepare(`INSERT INTO wallet_balance_history(wallet_id,available_pi,locked_pi,total_pi_assets,token_balances_json,recorded_at) VALUES(?,?,?,?,?,?)`)
      .bind(id,available,locked,total,j(account.balances),now).run();

    const hist=await syncEffectsPage(env,wallet);
    const backfill=await enrichHistoryRows(env,wallet,10,0,'newest');
    const duration=Date.now()-started;
    await env.DB.prepare(`UPDATE wallet_sync_state SET sync_status='success',last_success_at=CURRENT_TIMESTAMP,last_error=NULL,total_effects=total_effects+?,scanned_effects=scanned_effects+?,history_complete=?,updated_at=CURRENT_TIMESTAMP WHERE wallet_id=?`)
      .bind(hist.inserted,hist.scanned,hist.complete?1:0,id).run();
    await env.DB.prepare(`INSERT INTO wallet_sync_logs(run_id,wallet_id,wallet_name,wallet_address,history_mode,history_limit,status,duration_ms,detail) VALUES(?,?,?,?,?,?,'success',?,?)`)
      .bind(runId,id,wallet.wallet_name,wallet.address,wallet.history_mode,wallet.history_limit,duration,`Số dư/token/claimable đã cập nhật. Lịch sử: quét ${hist.scanned}, thêm ${hist.inserted}. Bổ sung lịch sử cũ: ${backfill.updated}/${backfill.processed}; lỗi ${backfill.failed}. ${backfill.errors?.length?JSON.stringify(backfill.errors.slice(0,5)):''} ${hist.note}`).run();
    return {wallet_id:id,wallet_name:wallet.wallet_name,available_pi:available,locked_pi:locked,total_pi_assets:total,token_count:account.balances.length,claimable_count:claimables.length,effects_scanned:hist.scanned,effects_inserted:hist.inserted,history_complete:hist.complete,history_note:hist.note,history_backfill:backfill,duration_ms:duration};
  } catch(e) {
    const msg=String(e?.message||e).slice(0,1800);
    const duration=Date.now()-started;
    await env.DB.prepare("UPDATE wallet_sync_state SET sync_status='failed',last_error=?,updated_at=CURRENT_TIMESTAMP WHERE wallet_id=?").bind(msg,id).run();
    await env.DB.prepare(`INSERT INTO wallet_sync_logs(run_id,wallet_id,wallet_name,wallet_address,history_mode,history_limit,status,duration_ms,detail) VALUES(?,?,?,?,?,?,'failed',?,?)`).bind(runId,id,wallet.wallet_name,wallet.address,wallet.history_mode,wallet.history_limit,duration,msg).run();
    throw e;
  }
}
async function syncEffectsPage(env,wallet) {
  const id=wallet.id, mode=historyMode(wallet.history_mode), limit=historyLimit(wallet.history_limit);
  const state=await env.DB.prepare('SELECT * FROM wallet_sync_state WHERE wallet_id=?').bind(id).first();
  let path, records=[], complete=false, nextCursor=null, note='';
  if(mode==='all') {
    const cursor=state?.oldest_paging_token||'';
    path=`/accounts/${encodeURIComponent(wallet.address)}/effects?limit=${PAGE_SIZE}&order=asc${cursor?'&cursor='+encodeURIComponent(cursor):''}`;
    const page=await horizon(path); records=page?._embedded?.records;
    if(!Array.isArray(records)) throw new Error('Pi Horizon effects trả về dữ liệu không hợp lệ.');
    const last=records.length?String(records[records.length-1].paging_token||''):cursor;
    nextCursor=last||cursor;
    complete=records.length<PAGE_SIZE || !page?._links?.next?.href;
    note=complete?'Đã quét hết lịch sử hiện có.':'Còn trang lịch sử; nhấn đồng bộ ở lượt sau để tiếp tục.';
    if(nextCursor) await env.DB.prepare('UPDATE wallet_sync_state SET oldest_paging_token=?,updated_at=CURRENT_TIMESTAMP WHERE wallet_id=?').bind(nextCursor,id).run();
  } else {
    const cursor=state?.newest_paging_token||'';
    if(!cursor) {
      let pageUrl=`/accounts/${encodeURIComponent(wallet.address)}/effects?limit=${PAGE_SIZE}&order=desc`;
      const collected=[]; let pages=0, newest='';
      while(pageUrl && collected.length<limit && pages<Math.min(MAX_PAGES_PER_SYNC,Math.ceil(limit/PAGE_SIZE))) {
        const page=await horizon(pageUrl), arr=page?._embedded?.records;
        if(!Array.isArray(arr)) throw new Error('Pi Horizon effects trả về dữ liệu không hợp lệ.');
        if(!arr.length) break;
        for(const e of arr){collected.push(e);const t=String(e.paging_token||'');if(t&&(!newest||compareToken(t,newest)>0))newest=t;}
        pageUrl=page?._links?.next?.href||''; pages++;
        if(arr.length<PAGE_SIZE) break;
      }
      records=collected.slice(0,limit).reverse(); nextCursor=newest;
      complete=collected.length<limit;
      note=complete?'Đã tải hết lịch sử trong phạm vi yêu cầu.':'Đã tải một phần lịch sử ban đầu; phạm vi được giới hạn theo cài đặt ví.';
    } else {
      path=`/accounts/${encodeURIComponent(wallet.address)}/effects?limit=${PAGE_SIZE}&order=asc&cursor=${encodeURIComponent(cursor)}`;
      const page=await horizon(path); records=page?._embedded?.records;
      if(!Array.isArray(records)) throw new Error('Pi Horizon effects trả về dữ liệu không hợp lệ.');
      nextCursor=records.length?String(records[records.length-1].paging_token||cursor):cursor;
      complete=records.length<PAGE_SIZE;
      note=records.length>=PAGE_SIZE?'Đã lấy một trang giao dịch mới; sẽ tiếp tục ở lượt đồng bộ kế tiếp.':'Đã cập nhật đến giao dịch mới nhất.';
    }
    if(nextCursor) await env.DB.prepare('UPDATE wallet_sync_state SET newest_paging_token=?,updated_at=CURRENT_TIMESTAMP WHERE wallet_id=?').bind(nextCursor,id).run();
  }
  const inserted=await storeEffects(env,wallet,records);
  // Preserve all existing history rows. history_limit controls initial fetch/display scope, never deletes stored history.
  return {inserted,scanned:records.length,complete,note};
}
async function ensureEnrichState(env) {
  // Additive helper table: does not alter or delete any existing wallet/history data.
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS wallet_history_enrich_state (
    wallet_id INTEGER PRIMARY KEY,
    last_id INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`).run();

  // Version the scan algorithm; v2.4.4 uses oldest-first selection and ignores the saved cursor for automatic runs.
  const columns = await env.DB.prepare('PRAGMA table_info(wallet_history_enrich_state)').all();
  if (!(columns.results || []).some(column => column.name === 'scan_version')) {
    await env.DB.prepare('ALTER TABLE wallet_history_enrich_state ADD COLUMN scan_version INTEGER NOT NULL DEFAULT 0').run();
  }

  // Per-row retry tracking prevents permanently unavailable counterparties from
  // monopolizing every enrichment cycle. All changes are additive and preserve history.
  const historyColumns = await env.DB.prepare('PRAGMA table_info(wallet_history)').all();
  const existing = new Set((historyColumns.results || []).map(column => column.name));
  if (!existing.has('enrich_attempts')) {
    await env.DB.prepare('ALTER TABLE wallet_history ADD COLUMN enrich_attempts INTEGER NOT NULL DEFAULT 0').run();
  }
  if (!existing.has('enrich_last_attempt_at')) {
    await env.DB.prepare('ALTER TABLE wallet_history ADD COLUMN enrich_last_attempt_at TEXT').run();
  }
  if (!existing.has('enrich_status')) {
    await env.DB.prepare("ALTER TABLE wallet_history ADD COLUMN enrich_status TEXT NOT NULL DEFAULT ''").run();
  }
}

async function enrichHistoryRows(env,wallet,limit=5,afterId=null,priority='oldest') {
  const batchLimit=Math.max(1,Math.min(10,Math.floor(Number(limit)||5)));
  const automatic=afterId===null || afterId===undefined;
  await ensureEnrichState(env);
  // Automatic Cron processing always starts at the oldest eligible row.
  // last_id is retained only as telemetry/backward compatibility, never as a
  // filter. Explicit afterId remains available for manual paginated requests.
  const cursor=automatic?0:Math.max(0,Math.floor(Number(afterId)||0));
  const newest=priority==='newest';
  const cursorOperator=newest && cursor>0?'<':'>';
  const cursorEnabled=cursor>0;
  const stmt=env.DB.prepare(`SELECT id,effect_id,effect_type,effect_operation_transaction_json FROM wallet_history
    WHERE wallet_id=? AND (${cursorEnabled?`id ${cursorOperator} ?`:'1=1'}) AND (
      COALESCE(tx_hash,'')='' OR COALESCE(ledger,0)<=0 OR
      ((COALESCE(from_address,'')='' OR COALESCE(to_address,'' )='')
        AND COALESCE(enrich_status,'')<>'address_unavailable')
    ) AND (${ENRICH_RETRY_SQL})
      AND COALESCE(effect_operation_transaction_json,'')<>''
    ORDER BY id ${newest?'DESC':'ASC'} LIMIT ?`);
  const rows=cursorEnabled?await stmt.bind(wallet.id,cursor,batchLimit).all():await stmt.bind(wallet.id,batchLimit).all();
  const items=rows.results||[];
  const wrapped=false;

  let updated=0,failed=0,lastId=cursor;
  const errors=[];
  for(const row of items) {
    lastId=Number(row.id)||lastId;
    let stage='parse';
    try {
      let raw;
      try {
        raw=JSON.parse(row.effect_operation_transaction_json||'{}');
      } catch {
        throw new Error('JSON Effect lưu trong cơ sở dữ liệu không hợp lệ.');
      }
      if(!raw || typeof raw!=='object' || Array.isArray(raw)) {
        throw new Error('Cấu trúc Effect lưu trong cơ sở dữ liệu không hợp lệ.');
      }

      const effect=raw.effect||{};
      let op=raw.operation||null, tx=raw.transaction||null;
      const fetchWarnings=[];
      const opHref=effect?._links?.operation?.href;
      const effectTxHref=effect?._links?.transaction?.href;
      stage='fetch_operation';
      if(!op && opHref) {
        try { op=await horizonAbsolute(horizonHref(opHref),2); }
        catch(err) { fetchWarnings.push('Operation: '+String(err?.message||err).slice(0,180)); }
      }
      // Some Horizon deployments expose the transaction link on the Effect itself,
      // while others expose it only through the Operation.
      const txHref=op?._links?.transaction?.href||effectTxHref;
      let hash=String(op?.transaction_hash||tx?.hash||tx?.id||effect?.transaction_hash||'');
      if(!hash && txHref) {
        try { const u=new URL(horizonHref(txHref)); hash=decodeURIComponent(u.pathname.split('/').filter(Boolean).pop()||''); }
        catch {}
      }
      stage='fetch_transaction';
      if(!tx && txHref) {
        try { tx=await horizonAbsolute(horizonHref(txHref),2); }
        catch(err) { fetchWarnings.push('Transaction link: '+String(err?.message||err).slice(0,180)); }
      }
      // Fallback to the canonical transaction endpoint when the link was absent
      // or did not return a transaction object.
      if(!tx && hash) {
        try { tx=await horizon(`/transactions/${encodeURIComponent(hash)}`,2); }
        catch(err) { fetchWarnings.push('Transaction lookup: '+String(err?.message||err).slice(0,180)); }
      }

      // Use the strongest fields available across Effect, Operation and Transaction.
      // For account_credited/account_debited, Effect.account is the monitored wallet,
      // not the counterparty. The counterparty comes from Operation/Transaction.
      const finalHash=String(tx?.hash||tx?.id||op?.transaction_hash||effect?.transaction_hash||hash||'');
      const operationType=String(op?.type||'');
      const effectType=String(row.effect_type||'');
      let from=String(op?.from||op?.funder||op?.source_account||tx?.source_account||effect?.from||'');
      let to=String(op?.to||op?.destination||op?.into||effect?.to||'');
      // Horizon uses different field names for account creation and account merge.
      if(operationType==='create_account') {
        from=from||String(op?.funder||op?.source_account||'');
        to=to||String(op?.account||'');
      } else if(operationType==='account_merge') {
        from=from||String(op?.account||op?.source_account||'');
        to=to||String(op?.into||'');
      }
      const effectAccount=String(effect?.account||'');
      if(effectType==='account_credited') to=to||effectAccount;
      if(effectType==='account_debited') from=from||effectAccount;
      const ledger=Number(tx?.ledger||op?.ledger||effect?.ledger||0);
      const fee=Number.parseInt(tx?.fee_charged||op?.fee_charged||'',10);
      const memoType=String(tx?.memo_type||'');
      const memo=tx?.memo===undefined?'':String(tx.memo);
      const source=String(op?.source_account||tx?.source_account||effect?.account||wallet.address);
      const assetType=String(effect?.asset_type||op?.asset_type||'');
      const assetCode=String(effect?.asset_code||op?.asset_code||(assetType==='native'?'PI':''));
      const assetIssuer=String(effect?.asset_issuer||op?.asset_issuer||'');

      // Persist every field that is available. Some Horizon effects do not
      // expose a counterparty or even an Operation link; that must not block
      // saving a known ledger/hash/address or stop later rows in the batch.
      const missing=[];
      if(!finalHash) missing.push('transaction_hash');
      if(!(ledger>0)) missing.push('ledger');
      if(!from || !to) missing.push('counterparty_address');
      const addressUnavailable = missing.includes('counterparty_address') && fetchWarnings.length===0 && !['account_credited','account_debited'].includes(effectType);
      const merged=j({effect,operation:op,transaction:tx});
      stage='update_wallet_history';
      await env.DB.prepare(`UPDATE wallet_history SET
        asset_type=CASE WHEN ?<>'' THEN ? ELSE asset_type END,
        asset_code=CASE WHEN ?<>'' THEN ? ELSE asset_code END,
        asset_issuer=CASE WHEN ?<>'' THEN ? ELSE asset_issuer END,
        from_address=CASE WHEN ?<>'' THEN ? ELSE from_address END,
        to_address=CASE WHEN ?<>'' THEN ? ELSE to_address END,
        source_account=CASE WHEN ?<>'' THEN ? ELSE source_account END,
        ledger=CASE WHEN ?>0 THEN ? ELSE ledger END,
        fee_stroops=CASE WHEN ?>=0 THEN ? ELSE fee_stroops END,
        memo_type=CASE WHEN ?<>'' THEN ? ELSE memo_type END,
        memo=CASE WHEN ?<>'' THEN ? ELSE memo END,
        tx_hash=CASE WHEN ?<>'' THEN ? ELSE tx_hash END,
        effect_operation_transaction_json=?,
        enrich_attempts=COALESCE(enrich_attempts,0)+1,
        enrich_last_attempt_at=CURRENT_TIMESTAMP,
        enrich_status=?
        WHERE id=? AND wallet_id=?`).bind(
          assetType,assetType,assetCode,assetCode,assetIssuer,assetIssuer,
          from,from,to,to,source,source,ledger,ledger,Number.isFinite(fee)?fee:-1,Number.isFinite(fee)?fee:-1,
          memoType,memoType,memo,memo,finalHash,finalHash,merged,missing.length?(addressUnavailable?'address_unavailable':'partial'):'complete',row.id,wallet.id).run();

      // Update only an existing companion row; do not create duplicate effects.
      stage='update_wallet_effects';
      await env.DB.prepare(`UPDATE wallet_effects SET
        asset_type=CASE WHEN ?<>'' THEN ? ELSE asset_type END,
        asset_code=CASE WHEN ?<>'' THEN ? ELSE asset_code END,
        asset_issuer=CASE WHEN ?<>'' THEN ? ELSE asset_issuer END,
        from_address=CASE WHEN ?<>'' THEN ? ELSE from_address END,
        to_address=CASE WHEN ?<>'' THEN ? ELSE to_address END,
        source_account=CASE WHEN ?<>'' THEN ? ELSE source_account END,
        ledger=CASE WHEN ?>0 THEN ? ELSE ledger END,
        fee_charged=CASE WHEN ?<>'' THEN ? ELSE fee_charged END,
        memo_type=CASE WHEN ?<>'' THEN ? ELSE memo_type END,
        memo=CASE WHEN ?<>'' THEN ? ELSE memo END,
        tx_hash=CASE WHEN ?<>'' THEN ? ELSE tx_hash END,
        operation_json=CASE WHEN ?<>'' THEN ? ELSE operation_json END,
        transaction_json=CASE WHEN ?<>'' THEN ? ELSE transaction_json END
        WHERE wallet_id=? AND effect_id=?`).bind(
          assetType,assetType,assetCode,assetCode,assetIssuer,assetIssuer,
          from,from,to,to,source,source,ledger,ledger,
          Number.isFinite(fee)?String(fee):'',Number.isFinite(fee)?String(fee):'',
          memoType,memoType,memo,memo,finalHash,finalHash,j(op),j(op),j(tx),j(tx),wallet.id,row.effect_id||'').run();
      updated++;
      if(missing.length || fetchWarnings.length) {
        errors.push({id:Number(row.id)||0,effect_id:String(row.effect_id||''),stage:addressUnavailable?'address_unavailable':'partial',missing,warnings:fetchWarnings});
      }
    } catch(e) {
      failed++;
      try {
        await env.DB.prepare(`UPDATE wallet_history SET
          enrich_attempts=COALESCE(enrich_attempts,0)+1,
          enrich_last_attempt_at=CURRENT_TIMESTAMP,
          enrich_status='error'
          WHERE id=? AND wallet_id=?`).bind(row.id,wallet.id).run();
      } catch (trackingError) {
        console.warn('[PiMonitor] Could not record enrichment retry state', String(trackingError?.message||trackingError));
      }
      errors.push({id:Number(row.id)||0,effect_id:String(row.effect_id||''),stage,error:String(e?.message||e||'Unknown error').slice(0,300)});
    }
  }

  if(automatic) {
    // Keep the last processed ID for diagnostics only. It is not used to skip
    // older pending rows; every Cron run selects oldest-first with retry backoff.
    await env.DB.prepare(`INSERT INTO wallet_history_enrich_state(wallet_id,last_id,updated_at,scan_version)
      VALUES(?,?,CURRENT_TIMESTAMP,6)
      ON CONFLICT(wallet_id) DO UPDATE SET
        last_id=excluded.last_id,
        scan_version=6,
        updated_at=CURRENT_TIMESTAMP`)
      .bind(wallet.id,lastId).run();
  }
  return {processed:items.length,updated,failed,errors,next_after_id:items.length?lastId:null,has_more:items.length===batchLimit,wrapped};
}

async function storeEffects(env,wallet,effects) {
  if(!effects.length) return 0;
  const pending=[];
  for(const e of effects) {
    const eid=String(e.id||e.paging_token||''); if(!eid) continue;
    const exists=await env.DB.prepare('SELECT 1 AS ok FROM wallet_history WHERE wallet_id=? AND effect_id=?').bind(wallet.id,eid).first();
    if(!exists) pending.push(e);
  }
  if(!pending.length) return 0;
  // IMPORTANT: Do not fetch Operation/Transaction for every new Effect here.
  // That created hundreds of outbound subrequests in one Worker invocation and
  // exhausted Cloudflare's subrequest quota. Store the Effect payload first;
  // enrichHistoryRows() will fetch details in a small, bounded batch afterward.
  let inserted=0, batch=[];
  for(const e of pending) {
    const eid=String(e.id||e.paging_token||''), type=String(e.type||''), amount=signedAmount(e);
    const created=String(e.created_at||''), local=created?vnTime(created):'';
    const fee=Number.parseInt(e.fee_charged||'',10);
    const memoType=String(e.memo_type||''), memo=e.memo===undefined?'':String(e.memo);
    const assetType=String(e.asset_type||''), code=String(e.asset_code||''), issuer=String(e.asset_issuer||'');
    const hash=String(e.transaction_hash||'');
    const raw=j({effect:e,operation:null,transaction:null});
    batch.push(env.DB.prepare(`INSERT OR IGNORE INTO wallet_history(wallet_id,time_vn,time_utc,change_type,effect_type,asset_amount,fee_stroops,from_address,to_address,source_account,ledger,memo_type,memo,tx_hash,effect_id,effect_operation_transaction_json,asset_type,asset_code,asset_issuer,paging_token) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(wallet.id,local,created,effectLabel(type),type,amount,Number.isFinite(fee)?fee:null,'','',String(e.account||wallet.address),Number(e.ledger||0),memoType,memo,hash,eid,raw,assetType,code,issuer,String(e.paging_token||'')));
    batch.push(env.DB.prepare(`INSERT OR IGNORE INTO wallet_effects(wallet_id,effect_id,paging_token,created_at,effect_type,effect_label,amount,asset_type,asset_code,asset_issuer,fee_charged,from_address,to_address,source_account,ledger,memo_type,memo,tx_hash,operation_json,transaction_json,created_at_local) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(wallet.id,eid,String(e.paging_token||''),created,type,effectLabel(type),amount,assetType,code,issuer,Number.isFinite(fee)?String(fee):'', '', '',String(e.account||wallet.address),Number(e.ledger||0),memoType,memo,hash,'','',local));
    if(batch.length>=MAX_BATCH) {
      const r=await env.DB.batch(batch);
      inserted+=r.filter(z=>Number(z.meta?.changes||0)>0).length;
      batch=[];
    }
  }
  if(batch.length) {
    const r=await env.DB.batch(batch);
    inserted+=r.filter(z=>Number(z.meta?.changes||0)>0).length;
  }
  return Math.floor(inserted/2);
}

function horizonHref(href) {
  const u=new URL(String(href||''),HORIZON);
  const base=new URL(HORIZON);
  if(u.origin!==base.origin) throw new Error('Liên kết Horizon không thuộc Pi Mainnet.');
  return u.toString();
}
async function horizon(path,maxAttempts=5) { return horizonAbsolute(path.startsWith('http')?path:HORIZON+path,maxAttempts); }
async function horizonAbsolute(url,maxAttempts=5) {
  let last;
  const attempts=Math.max(1,Math.min(5,Math.floor(Number(maxAttempts)||5)));
  for(let attempt=0;attempt<attempts;attempt++) {
    try {
      const r=await fetch(url,{headers:{Accept:'application/json'}});
      if(r.status===404) throw new Error('Không tìm thấy dữ liệu trên Pi Mainnet (HTTP 404).');
      if(r.ok){try{return await r.json();}catch{throw new Error('Pi Horizon trả về JSON không hợp lệ.');}}
      const body=(await r.text()).slice(0,350); last=new Error(`Pi Horizon HTTP ${r.status}: ${body}`);
      if(r.status!==429&&r.status<500) throw last;
    } catch(e){last=e;if(!/HTTP 429|HTTP 5\d\d|fetch failed|network/i.test(String(e.message||e))) throw e;}
    if(attempt<attempts-1) await new Promise(resolve=>setTimeout(resolve,Math.min(5000,400*2**attempt)));
  }
  throw last||new Error('Không thể kết nối Pi Horizon.');
}
async function horizonRecords(path,maxPages=20){let url=path,out=[],seen=new Set(),n=0;while(url&&n<maxPages&&!seen.has(url)){seen.add(url);const p=await horizon(url),a=p?._embedded?.records;if(!Array.isArray(a))throw new Error('Dữ liệu phân trang Pi Horizon không hợp lệ.');out.push(...a);n++;url=p?._links?.next?.href||'';if(a.length<PAGE_SIZE)break;}return out;}
let memberSchemaReady=false;
async function ensureMemberSchema(env){
  if(memberSchemaReady)return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS members(
    id INTEGER PRIMARY KEY AUTOINCREMENT,pi_uid TEXT NOT NULL UNIQUE,username TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'member',status TEXT NOT NULL DEFAULT 'active',plan_id INTEGER,
    cooldown_override_seconds INTEGER,last_sync_requested_at TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_login_at TEXT)`).run();
  const walletCols=await env.DB.prepare('PRAGMA table_info(wallets)').all();
  if(!(walletCols.results||[]).some(x=>x.name==='member_id'))await env.DB.prepare('ALTER TABLE wallets ADD COLUMN member_id INTEGER').run();
  const planCols=await env.DB.prepare('PRAGMA table_info(plans)').all();
  if(!(planCols.results||[]).some(x=>x.name==='sync_cooldown_seconds')){
    await env.DB.prepare('ALTER TABLE plans ADD COLUMN sync_cooldown_seconds INTEGER NOT NULL DEFAULT 60').run();
    await env.DB.prepare("UPDATE plans SET sync_cooldown_seconds=CASE UPPER(plan_code) WHEN 'BASIC' THEN 30 WHEN 'PREMIUM' THEN 15 ELSE 60 END").run();
  }
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_wallets_member_id ON wallets(member_id)').run();
  memberSchemaReady=true;
}
async function verifyPiAccessToken(token,env){
  const accessToken=String(token||'').trim();
  if(!accessToken||accessToken.length>4096)return null;
  const headers={Authorization:'Bearer '+accessToken,Accept:'application/json'};
  const response=await fetch((env.PI_AUTH_API_BASE||'https://api.minepi.com')+'/v2/me',{headers});
  if(!response.ok)return null;
  const data=await response.json();
  // Pi Platform API returns the verified Pioneer inside data.user.
  // Accept the direct UserDTO shape as a compatibility fallback.
  const user=data?.user||data;
  if(!user||!user.uid)return null;
  return {uid:String(user.uid),username:String(user.username||'Pi user')};
}
async function authenticateMember(req,env){
  const h=req.headers.get('Authorization')||'',token=h.startsWith('Bearer ')?h.slice(7).trim():'';
  const identity=await verifyPiAccessToken(token,env);
  if(!identity)return {error:error('Cần đăng nhập lại bằng Pi Browser.',401)};
  const member=await env.DB.prepare('SELECT * FROM members WHERE pi_uid=?').bind(identity.uid).first();
  if(!member)return {error:error('Chưa khởi tạo hồ sơ thành viên. Hãy đăng nhập lại.',401)};
  return {member};
}
async function authorizeAdmin(req,env){
  const keyAuth=authorize(req,env);
  if(!keyAuth)return null;
  try{
    await ensureMemberSchema(env);
    const h=req.headers.get('Authorization')||'',token=h.startsWith('Bearer ')?h.slice(7).trim():'';
    const identity=await verifyPiAccessToken(token,env);
    if(identity){
      const member=await env.DB.prepare("SELECT role,status FROM members WHERE pi_uid=?").bind(identity.uid).first();
      if(member&&member.role==='admin'&&member.status==='active')return null;
    }
  }catch(e){console.error('Pi admin authorization failed:',String(e?.message||e));}
  return keyAuth;
}
function authorize(req,env){const configured=String(env.OWNER_ADMIN_KEY||env.ADMIN_KEY||'');if(!configured)return error('Worker chưa cấu hình Secret OWNER_ADMIN_KEY.',503);const h=req.headers.get('Authorization')||'',v=h.startsWith('Bearer ')?h.slice(7).trim():'';if(v.length!==configured.length)return error('Không có quyền truy cập. OWNER_ADMIN_KEY không hợp lệ.',401);let d=0;for(let i=0;i<v.length;i++)d|=v.charCodeAt(i)^configured.charCodeAt(i);return d?error('Không có quyền truy cập. OWNER_ADMIN_KEY không hợp lệ.',401):null;}
async function readJson(req){try{const x=await req.json();if(!x||typeof x!=='object'||Array.isArray(x))throw 0;return x;}catch{throw new Error('Nội dung yêu cầu phải là JSON hợp lệ.');}}
function validAddress(s){return /^G[A-Z2-7]{55}$/.test(s||'');}
function clean(s,n){return String(s||'').trim().slice(0,n);}
function historyMode(v){return String(v||'').toLowerCase()==='partial'?'partial':'all';}
function historyLimit(v){const n=Math.floor(Number(v||DEFAULT_LIMIT));return Math.max(1,Math.min(MAX_LIMIT,Number.isFinite(n)?n:DEFAULT_LIMIT));}
function j(v){try{return v==null?'':JSON.stringify(v);}catch{return '';}}
function unlockAt(ps){const a=[];const walk=p=>{if(!p||typeof p!=='object')return;if(p.abs_before)a.push(String(p.abs_before));if(p.not)walk(p.not);(p.and||[]).forEach(walk);(p.or||[]).forEach(walk);};(ps||[]).forEach(walk);return a.join(' | ');}
function signedAmount(e){const n=Number(e.amount??e.starting_balance??0);if(e.type==='account_debited')return -Math.abs(n);if(['account_credited','account_created'].includes(e.type))return Math.abs(n);return n;}
function effectLabel(t){return ({account_credited:'Nhận tài sản',account_debited:'Chuyển tài sản',account_created:'Khởi tạo ví',claimable_balance_created:'Tạo khoản khóa',claimable_balance_claimed:'Nhận khoản khóa',trade:'Giao dịch',offer_created:'Tạo lệnh',offer_removed:'Xóa lệnh',offer_updated:'Cập nhật lệnh'})[t]||t||'Biến động';}
function compareToken(a,b){a=String(a||'');b=String(b||'');if(/^\d+$/.test(a)&&/^\d+$/.test(b)){a=a.replace(/^0+(?=\d)/,'');b=b.replace(/^0+(?=\d)/,'');return a.length===b.length?(a===b?0:a<b?-1:1):a.length<b.length?-1:1;}return a.localeCompare(b);}
function vnTime(s){const d=new Date(s);if(!Number.isFinite(d.getTime()))return '';return new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(d).replace(',','');}
function cors(){return {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET,POST,PATCH,DELETE,OPTIONS','Access-Control-Allow-Headers':'Content-Type,Authorization','Content-Type':'application/json; charset=utf-8'};}
function json(x,status=200){return new Response(JSON.stringify(x,null,2),{status,headers:cors()});}
function error(s,status=400){return json({success:false,error:String(s).slice(0,1800)},status);}