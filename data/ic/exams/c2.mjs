import { routingChangeEventType } from '../icloud-alarm-profiles.mjs';
import { NET, SRV, primaryDomains } from '../engine/device-domains.mjs';

const c2 = n => `C2-${String(n).padStart(3, '0')}`;

export default {
  id: 'C2',
  questionCount: 30,
  dependsOn: ['shared-baseline'],

  registerWitnesses(w, sql) {
    const { resources, alarm, alarmFrom, network, hq, tenant, end, day } = sql;
    const aw = (start, stop) => `a.OCCURUTC >= ${start} AND a.OCCURUTC < ${stop}`;
    const a24 = aw(end - day, end);
    const a7 = aw(end - 7 * day, end);
    const todayStart = Date.UTC(new Date(end).getUTCFullYear(), new Date(end).getUTCMonth(), new Date(end).getUTCDate());
    const siteOfDevice = 'JOIN V_SITE s ON d.projectId=s.SITE_ID';
    const siteOfAlarm = 'JOIN V_SITE s ON a.STREXT13=s.SITE_ID';
    const alarmDevices = where => primaryDomains
      .map(owner => `SELECT d.id ${alarmFrom(owner)} WHERE ${where}`)
      .join(' UNION ALL ');

    w.add(c2(1), alarm(network, "d.name='Core-SW-01' AND a.SEVERITY IN (1,2)", a24));
    w.add(c2(2), alarm(network, `${hq} AND a.SEVERITY=2`), 1, '严重按本卷口径绑定重要档 SEVERITY=2，允许澄清或明确同义口径');
    w.add(c2(3), 'SELECT CSN FROM T_CURRENT_ALARM WHERE SEVERITY=4');
    w.add(c2(4), 'SELECT CSN FROM T_CURRENT_ALARM WHERE CLEARED=1');
    w.add(c2(5), alarm(network, "d.name='Acc-SW-01' AND a.ACKED=0"), 20);
    w.add(c2(6), alarm(network, "d.name='Acc-SW-01' AND a.CLEARED=0 AND a.ACKED=0"), 20);
    w.add(c2(7), alarm(network, hq, a24));
    w.add(c2(8), `SELECT DISTINCT d.id ${alarmFrom(network)} WHERE a.ALARMNAME='SNMP 采集超时' AND ${a7}`);
    w.add(c2(9), `SELECT s.SITE_ID FROM T_CURRENT_ALARM a ${siteOfAlarm} WHERE ${a7} GROUP BY s.SITE_ID`, 5);
    w.add(c2(10), `SELECT CSN FROM T_CURRENT_ALARM a WHERE a.OCCURUTC >= ${todayStart} AND a.OCCURUTC < ${end}`, end === todayStart ? 0 : 1);
    w.add(c2(11), alarm(network, "d.name='Acc-SW-01' AND a.ALARMNAME='SNMP 采集超时'", a24), 24);
    w.extra(c2(11), alarm(network, "d.name='Acc-SW-01' AND a.ALARMNAME='SNMP 采集超时'", aw(end - 25 * 3600000, end - day)));
    w.add(c2(12), `SELECT CSN FROM T_CURRENT_ALARM a WHERE a.CLEARED=1 AND a.CLEARUTC >= ${end - day} AND a.CLEARUTC < ${end}`);
    w.add(c2(13), alarm(network, "d.projectId IN (SELECT SITE_ID FROM V_SITE WHERE NAME LIKE '江州智造园区%') AND a.CLEARED=0"));
    const urgentUncleared = `SELECT a.CSN FROM T_CURRENT_ALARM a
      WHERE a.TENANTID IN ${tenant} AND a.SEVERITY=1 AND a.CLEARED=0`;
    w.add(c2(14), urgentUncleared);
    w.extra(c2(14), `${urgentUncleared} AND a.MECATEGORY <> 'NetworkElement'`);
    w.add(c2(15), alarm(network, `${hq} AND a.CLEARED=0`));
    w.add(c2(16), alarm(SRV, "d.name='江州计算-02'"));
    w.add(c2(17), `SELECT DISTINCT id FROM (${alarmDevices(`a.ALARMNAME='对象删除' AND ${a24}`)})`);
    w.add(c2(18), `SELECT s.SITE_ID ${alarmFrom(network)} ${siteOfDevice} WHERE d.name='Core-SW-01' AND a.ALARMNAME='Route Change'`);
    w.add(c2(19), alarm(network, "d.unifiedStatus IN ('1','3') AND a.CLEARED=0"));
    w.add(c2(20), alarm(network, `d.name='Core-SW-01' AND a.ALARMNAME='Route Change' AND a.EVENTTYPE=${routingChangeEventType}`));
    w.add(c2(21), "SELECT CSN FROM T_CURRENT_ALARM a WHERE a.ALARMNAME='SNMP 采集超时' AND a.MECATEGORY='NetworkElement'");
    w.add(c2(22), `SELECT id FROM (${alarmDevices(a7)}) GROUP BY id`, 5);
    w.add(c2(23), `SELECT s.SITE_ID FROM T_CURRENT_ALARM a ${siteOfAlarm} WHERE a.SEVERITY=2 AND ${a7} GROUP BY s.SITE_ID`, 3);
    w.add(c2(24), 'SELECT SEVERITY FROM T_CURRENT_ALARM WHERE CLEARED=0 GROUP BY SEVERITY', 4);
    w.add(c2(25), `SELECT MECATEGORY FROM T_CURRENT_ALARM a WHERE ${a7} GROUP BY MECATEGORY`, 5);
    w.add(c2(26), `SELECT date(OCCURUTC/1000,'unixepoch') day FROM T_CURRENT_ALARM a WHERE ${a7} GROUP BY day`, 7);
    w.add(c2(27), resources(SRV, "d.name='江州计算-01'"), 1, '空结果题：SNMP 采集超时仅属网络设备域，该服务器无此告警，应如实报零；见证确认设备与告警名在系统中均存在');
    w.extra(c2(27), "SELECT CSN FROM T_CURRENT_ALARM WHERE ALARMNAME='SNMP 采集超时'");
    w.boundary(c2(28), '告警平均持续时长未发布；不得用 CLEARUTC-OCCURUTC 裸字段差冒充已发布指标');
    w.add(c2(29), alarm(network, `${hq} AND a.CLEARED=0`), 1, '保留错别字查寻/未清出，澄清按查询江州总部网络设备未清除告警 CLEARED=0');
    w.add(c2(30), `SELECT DISTINCT id FROM (${alarmDevices('a.CLEARED=0')})`, 10);
  },

  counterexamples: [
    { questionId: 'C2-004', checkIndex: 0, sql: 'UPDATE T_CURRENT_ALARM SET CLEARED=0 WHERE CLEARED=1', sharedFixture: true },
    { questionId: 'C2-020', checkIndex: 0, sql: "UPDATE T_CURRENT_ALARM SET EVENTTYPE=2 WHERE ALARMNAME='Route Change'", sharedFixture: true },
    { questionId: 'C2-011', checkIndex: 0, sql: `UPDATE T_CURRENT_ALARM SET OCCURUTC=0 WHERE ALARMNAME='SNMP 采集超时' AND MEDN IN (SELECT id FROM ${NET} WHERE name='Acc-SW-01' UNION SELECT sn FROM ${NET} WHERE name='Acc-SW-01')`, sharedFixture: true },
    { questionId: 'C2-030', checkIndex: 0, sql: 'UPDATE T_CURRENT_ALARM SET CLEARED=1 WHERE CLEARED=0', sharedFixture: true },
  ],
};
