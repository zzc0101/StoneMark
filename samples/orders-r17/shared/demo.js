(async function initializeSample() {
  const params = new URLSearchParams(location.search);
  const scenarioId = params.get('stonemarkScenario');
  let projectRoot;

  async function findProjectManifest(pageUrl) {
    let current = pageUrl;
    for (let depth = 0; depth < 8; depth += 1) {
      const manifestUrl = new URL('stonemark.project.json', current);
      const response = await fetch(manifestUrl);
      if (response.ok) {
        projectRoot = new URL('.', manifestUrl);
        return response.json();
      }
      current = new URL('../', current);
    }
    throw new Error('找不到项目清单 stonemark.project.json');
  }

  function preserveNavigationContext() {
    document.querySelectorAll('a[href]').forEach((link) => {
      const target = new URL(link.href);
      if (target.origin !== location.origin) return;
      if (scenarioId) target.searchParams.set('stonemarkScenario', scenarioId);
      for (const [key, value] of params) {
        if (key !== 'stonemarkScenario' && !target.searchParams.has(key)) {
          target.searchParams.set(key, value);
        }
      }
      link.href = target.href;
    });
  }

  function reportScenarioError(error) {
    document.documentElement.dataset.stonemarkReady = 'false';
    const message = document.createElement('aside');
    message.className = 'scenario-error';
    message.setAttribute('role', 'alert');
    message.textContent = `场景无法启动：${error.message}`;
    document.body.prepend(message);
    document.querySelectorAll('button').forEach((button) => { button.disabled = true; });
    window.stonemarkScenarioError = error.message;
  }

  try {
    const manifest = await findProjectManifest(location.href);
    let fixture = { orderId: 'ORD-24018', result: 'success', reason: '审核通过' };
    if (scenarioId) {
      const scenario = (manifest.scenarios || []).find((item) => item.id === scenarioId);
      if (!scenario) throw new Error(`未知演示场景：${scenarioId}`);
      const response = await fetch(new URL(scenario.fixturePath, projectRoot));
      if (!response.ok) throw new Error(`场景数据缺失：${scenario.fixturePath}`);
      fixture = await response.json();
      if (!fixture || typeof fixture !== 'object' || Array.isArray(fixture) || !fixture.orderId || !['success', 'failure'].includes(fixture.result) || !fixture.reason) {
        throw new Error('场景数据无效：需要订单号、success/failure 结果和原因');
      }
    }

    window.stonemarkSample = { fixture, scenario: scenarioId, projectRoot };
    document.documentElement.dataset.stonemarkReady = 'true';
    document.dispatchEvent(new CustomEvent('stonemark:ready', { detail: { scenario: scenarioId, fixture } }));
    preserveNavigationContext();
    document.querySelectorAll('[data-order-id]').forEach((node) => { node.textContent = fixture.orderId; });
    document.querySelectorAll('[data-stonemark-open-review]').forEach((button) => {
      button.addEventListener('click', () => document.querySelector('#review-dialog').showModal());
    });
    document.querySelectorAll('[data-stonemark-close-review]').forEach((button) => {
      button.addEventListener('click', () => document.querySelector('#review-dialog').close());
    });
    document.querySelectorAll('[data-stonemark-submit-review]').forEach((button) => {
      button.addEventListener('click', () => {
        const input = document.querySelector('[data-stonemark-id="review.reason"]');
        const feedback = document.querySelector('[data-stonemark-id="review.error"]');
        if (fixture.result === 'failure') {
          feedback.textContent = fixture.reason;
          if (document.body.dataset.revision === 'R17') {
            document.querySelector('#review-dialog').close();
            input.value = '';
          }
          return;
        }
        feedback.textContent = fixture.reason;
        feedback.className = 'success';
      });
    });
  } catch (error) {
    reportScenarioError(error);
  }
}());
