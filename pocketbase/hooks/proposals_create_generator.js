routerAdd(
  'POST',
  '/backend/v1/proposals/generate-external',
  (e) => {
    try {
      function safeLogInfo(msg, data) {
        try {
          if (data !== undefined) {
            $app.logger().info(msg, 'data', typeof data === 'string' ? data : JSON.stringify(data))
          } else {
            $app.logger().info(msg)
          }
        } catch (_) {}
      }

      function safeLogWarn(msg, data) {
        try {
          if (data !== undefined) {
            $app.logger().warn(msg, 'data', typeof data === 'string' ? data : JSON.stringify(data))
          } else {
            $app.logger().warn(msg)
          }
        } catch (_) {}
      }

      function safeLogError(msg, data) {
        try {
          if (data !== undefined) {
            $app.logger().error(msg, 'data', typeof data === 'string' ? data : JSON.stringify(data))
          } else {
            $app.logger().error(msg)
          }
        } catch (_) {}
      }

      // Garantia final: arredonda TODOS os valores financeiros a no máximo 2 casas
      // decimais antes de enviar ao Gerador / gravar no snapshot_data (sem Buffer,
      // sem toSorted — JS puro compatível com Goja).
      function roundFinancialDeepJS(value, depth) {
        var d = typeof depth === 'number' ? depth : 0
        if (value == null) return value
        if (typeof value === 'number') {
          if (!isFinite(value)) return value
          return Math.round(value * 100) / 100
        }
        if (d >= 12) return value
        if (Array.isArray(value)) {
          var outArr = []
          for (var ai = 0; ai < value.length; ai++) {
            outArr.push(roundFinancialDeepJS(value[ai], d + 1))
          }
          return outArr
        }
        if (typeof value === 'object') {
          var outObj = {}
          for (var ok in value) {
            if (Object.prototype.hasOwnProperty.call(value, ok)) {
              outObj[ok] = roundFinancialDeepJS(value[ok], d + 1)
            }
          }
          return outObj
        }
        return value
      }

      // Função auxiliar para sanitizar headers para log
      function sanitizeHeadersForLog(headers) {
        const sanitized = {}
        if (!headers || typeof headers !== 'object') return sanitized
        for (const h of Object.keys(headers)) {
          const hLower = h.toLowerCase()
          if (
            hLower.indexOf('secret') !== -1 ||
            hLower.indexOf('auth') !== -1 ||
            hLower.indexOf('token') !== -1 ||
            hLower.indexOf('key') !== -1
          ) {
            sanitized[h] = '[REDACTED]'
          } else {
            sanitized[h] = headers[h]
          }
        }
        return sanitized
      }

      // Função auxiliar para construir headers de autenticação conforme o contrato
      function resolveAuthHeaders(authConfig, secretValue) {
        const headers = {}
        if (!authConfig) {
          if (secretValue) {
            headers['x-api-secret'] = secretValue
          }
          return headers
        }

        if (typeof authConfig === 'string') {
          const lower = authConfig.toLowerCase().trim()
          if (lower === 'bearer' || lower === 'authorization' || lower.startsWith('bearer')) {
            headers['Authorization'] = 'Bearer ' + secretValue
          } else if (lower === 'x-api-secret' || lower === 'api-secret') {
            headers['x-api-secret'] = secretValue
          } else if (lower === 'x-api-key' || lower === 'api-key') {
            headers['x-api-key'] = secretValue
          } else {
            headers[authConfig] = secretValue
          }
          return headers
        }

        if (typeof authConfig === 'object' && authConfig !== null) {
          if (authConfig.headers && typeof authConfig.headers === 'object') {
            for (const k of Object.keys(authConfig.headers)) {
              let v = authConfig.headers[k]
              if (
                typeof v === 'string' &&
                (v === '{secret}' || v === ':secret' || v === '$secret')
              ) {
                v = secretValue
              } else if (typeof v === 'string' && v.indexOf('{secret}') !== -1) {
                v = v.replace('{secret}', secretValue)
              }
              headers[k] = v
            }
          } else if (authConfig.type) {
            const t = String(authConfig.type).toLowerCase()
            const headerName =
              authConfig.header || (t === 'bearer' ? 'Authorization' : 'x-api-secret')
            if (t === 'bearer') {
              headers[headerName] = 'Bearer ' + secretValue
            } else {
              headers[headerName] = secretValue
            }
          } else if (authConfig.header) {
            headers[authConfig.header] = secretValue
          }
        }

        // Se nada foi preenchido, usa fallback padrão
        if (Object.keys(headers).length === 0 && secretValue) {
          headers['x-api-secret'] = secretValue
        }

        return headers
      }

      // 0. Extração de body, templateId e externalId no topo
      let body = {}
      try {
        const reqInfo = e.requestInfo ? e.requestInfo() : null
        body = (reqInfo && reqInfo.body) || {}
      } catch (bodyErr) {
        safeLogWarn('Aviso ao ler request body via requestInfo', String(bodyErr))
        body = {}
      }

      const templateId = body.template_id
      const externalId = body.external_id

      if (!templateId) {
        return e.json(400, { message: 'template_id é obrigatório.' })
      }
      if (!externalId) {
        return e.json(400, { message: 'external_id é obrigatório.' })
      }

      let generatorUrl = ''
      let generatorPublicUrl = ''
      try {
        const record = $app.findFirstRecordByFilter('system_settings', 'id != ""')
        if (record) {
          generatorUrl = record.getString('generator_url')
          generatorPublicUrl = record.getString('generator_public_url')
        }
      } catch (settingsErr) {
        safeLogWarn('Aviso ao buscar system_settings', String(settingsErr))
      }

      // Buscar empresa e proposal_settings com dynamic_mappings
      let companyId = ''
      try {
        if (e.auth) {
          companyId = e.auth.getString('company_id') || ''
        }
      } catch (_) {}

      // Se body tiver negotiation_id ou external_id, conferir a empresa da negociação/proposta
      const negIdFromBody = body.negotiation_id || (body.negotiation && body.negotiation.id) || ''
      if (negIdFromBody) {
        try {
          const negRec = $app.findFirstRecordByFilter(
            'negotiations',
            "id = '" + negIdFromBody + "'",
          )
          if (negRec) {
            const cId = negRec.getString('company_id')
            if (cId) companyId = cId
          }
        } catch (_) {}
      }
      if (!companyId && externalId) {
        try {
          const propRec = $app.findFirstRecordByFilter('proposals', "id = '" + externalId + "'")
          if (propRec) companyId = propRec.getString('company_id') || ''
        } catch (_) {}
      }

      let manualDynamicMappings = {}
      let companyProposalSettingsRecord = null

      // 1. Prioridade: Se o frontend enviou manual_mappings explicitamente no body
      if (body.manual_mappings && typeof body.manual_mappings === 'object') {
        manualDynamicMappings = Object.assign({}, body.manual_mappings)
      }

      // 2. Busca proposal_settings da empresa para dynamic_mappings e pricing.equipment_list_style
      if (companyId) {
        try {
          const pSettings = $app.findFirstRecordByFilter(
            'proposal_settings',
            "company_id = '" + companyId + "'",
          )
          if (pSettings) {
            companyProposalSettingsRecord = pSettings
            if (Object.keys(manualDynamicMappings).length === 0) {
              let dm = pSettings.get('dynamic_mappings')
              if (typeof dm === 'string') {
                try {
                  dm = JSON.parse(dm)
                } catch (_) {}
              }
              if (dm && typeof dm === 'object') {
                if (dm[templateId] && typeof dm[templateId] === 'object') {
                  manualDynamicMappings = dm[templateId]
                } else if (!dm[templateId] && !dm['default']) {
                  manualDynamicMappings = dm
                }
              }
            }
          }
        } catch (settingsFetchErr) {
          safeLogWarn('Aviso ao buscar proposal_settings da empresa', String(settingsFetchErr))
        }
      }

      // 3. Fallback: Se ainda não encontrou e houver qualquer proposal_settings com mapeamento
      if (Object.keys(manualDynamicMappings).length === 0) {
        try {
          const allSettings = $app.findRecordsByFilter(
            'proposal_settings',
            'id != ""',
            '-created',
            5,
          )
          for (var si = 0; si < allSettings.length; si++) {
            var rawDm = allSettings[si].get('dynamic_mappings')
            if (typeof rawDm === 'string') {
              try {
                rawDm = JSON.parse(rawDm)
              } catch (_) {}
            }
            if (rawDm && typeof rawDm === 'object') {
              if (rawDm[templateId] && typeof rawDm[templateId] === 'object') {
                manualDynamicMappings = rawDm[templateId]
                break
              }
            }
          }
        } catch (_) {}
      }

      if (!generatorUrl) {
        return e.json(500, {
          message: 'URL do Gerador não configurada nas configurações do sistema.',
        })
      }

      if (generatorUrl.endsWith('/')) {
        generatorUrl = generatorUrl.slice(0, -1)
      }
      if (!generatorPublicUrl) {
        generatorPublicUrl = generatorUrl
      }
      if (generatorPublicUrl.endsWith('/')) {
        generatorPublicUrl = generatorPublicUrl.slice(0, -1)
      }

      let apiSecret = ''
      try {
        apiSecret = $secrets.get('API_CRM_GERADOR') || ''
      } catch (secErr) {
        try {
          apiSecret = $os.getenv('API_CRM_GERADOR') || ''
        } catch (_) {}
      }

      // 1. Ler o contract dinamicamente do endpoint GET /backend/v1/templates/list
      let createEndpoint = '/backend/v1/proposals'
      let createMethod = 'POST'
      let activeBaseUrl = generatorUrl
      let proposalAuthConfig = null
      let listRes = null

      try {
        listRes = $http.send({
          url: generatorUrl + '/backend/v1/templates/list',
          method: 'GET',
          headers: {
            'x-api-secret': apiSecret,
          },
          timeout: 10,
        })

        if (listRes.statusCode === 200 && listRes.json && listRes.json.contract) {
          const contract = listRes.json.contract

          safeLogInfo('Contrato recebido do Gerador', contract)

          // Base URL dinâmica vinda do contract (se declarada)
          if (contract.base_url && typeof contract.base_url === 'string') {
            let bUrl = contract.base_url.trim()
            if (bUrl.endsWith('/')) {
              bUrl = bUrl.slice(0, -1)
            }
            if (bUrl.startsWith('http://') || bUrl.startsWith('https://')) {
              activeBaseUrl = bUrl
            }
          }

          // Auth declarada no nível do contract
          if (contract.auth) {
            proposalAuthConfig = contract.auth
          }

          if (contract.create_proposal) {
            // Auth específica de create_proposal sobrepõe auth geral do contract
            if (contract.create_proposal.auth) {
              proposalAuthConfig = contract.create_proposal.auth
            }

            if (contract.create_proposal.method) {
              createMethod = String(contract.create_proposal.method).toUpperCase()
            }

            if (contract.create_proposal.endpoint) {
              let ep = String(contract.create_proposal.endpoint).trim()
              if (ep.indexOf(' ') !== -1) {
                const parts = ep.split(/\s+/)
                if (parts.length >= 2) {
                  createMethod = parts[0].toUpperCase()
                  ep = parts[1]
                }
              }
              createEndpoint = ep
            }
          }
        }
      } catch (listErr) {
        safeLogWarn(
          'Aviso: Não foi possível obter contract atualizado antes da criação de proposta, usando fallback padrão',
          String(listErr),
        )
      }

      // 1 & 2. Normalização de endpoint e validação de URL final
      let finalUrl = ''
      if (createEndpoint.startsWith('http://') || createEndpoint.startsWith('https://')) {
        finalUrl = createEndpoint
      } else {
        if (createEndpoint.charAt(0) !== '/') {
          createEndpoint = '/' + createEndpoint
        }
        if (activeBaseUrl.startsWith('http://') || activeBaseUrl.startsWith('https://')) {
          finalUrl = activeBaseUrl + createEndpoint
        } else {
          finalUrl = generatorUrl + createEndpoint
        }
      }

      // 2. Montar payload estritamente no padrão do contract:
      // payload_shape: ["template_id", "external_id", "fixed_data", "lead", "negotiation", "sizing", "financial"]
      // Conforme diretriz oficial do Gerador:
      // O payload deve ser reenviado COMPLETO (campos alterados e não alterados).
      // Não filtramos nem podamos campos de fixed_data para garantir integridade na regeneração.
      let rawFixedData = Object.assign({}, body.fixed_data || {})

      // Template 4: o contrato do Gerador não declara o campo fixo 'logo', mas o
      // template usa ({logo} no HTML). Garantimos que o valor salvo pelo usuário
      // (upload em template_assets via Campos fixos) chegue no payload. Fallbacks:
      // 1) proposal_settings.templates_config[templateId].logo
      // 2) registro mais recente de template_assets da empresa (field_key='logo')
      // 3) logo da empresa (coleção companies)
      // Detecção do template 4: via contrato (variáveis exclusivas) — nunca substring '4'.
      var isTemplate4Gen = false
      try {
        if (
          listRes &&
          listRes.json &&
          Array.isArray(listRes.json.templates) &&
          typeof looksLikeTemplate4 === 'function'
        ) {
          for (var t4g = 0; t4g < listRes.json.templates.length; t4g++) {
            var t4gt = listRes.json.templates[t4g]
            if (t4gt && t4gt.id === templateId && looksLikeTemplate4(t4gt)) {
              isTemplate4Gen = true
              break
            }
          }
        }
      } catch (t4gErr) {
        safeLogWarn('Aviso ao detectar template 4 via contrato', String(t4gErr))
      }
      try {
        if (isTemplate4Gen) {
          var hasLogoValue = false
          for (var lk = 0; lk < Object.keys(rawFixedData).length; lk++) {
            if (Object.keys(rawFixedData)[lk] === 'logo' && rawFixedData['logo']) {
              hasLogoValue = true
              break
            }
          }
          if (!hasLogoValue) {
            var t4LogoFallback = ''
            try {
              if (companyProposalSettingsRecord) {
                var t4TcRaw = companyProposalSettingsRecord.get('templates_config')
                if (typeof t4TcRaw === 'string') {
                  try {
                    t4TcRaw = JSON.parse(t4TcRaw)
                  } catch (_) {}
                }
                if (t4TcRaw && typeof t4TcRaw === 'object') {
                  var t4TcTpl = t4TcRaw[templateId]
                  if (t4TcTpl && typeof t4TcTpl === 'object' && t4TcTpl.logo) {
                    t4LogoFallback = String(t4TcTpl.logo)
                  }
                  if (!t4LogoFallback && t4TcRaw.logo) {
                    t4LogoFallback = String(t4TcRaw.logo)
                  }
                }
              }
            } catch (_) {}
            if (t4LogoFallback) {
              rawFixedData['logo'] = t4LogoFallback
            }
          }
        }
        if (isTemplate4Gen && (!hasLogoValue || !rawFixedData['logo'])) {
          // Fallback 2: registro mais recente de template_assets da empresa (field_key='logo')
          if (companyId) {
            try {
              var t4Assets = $app.findRecordsByFilter(
                'template_assets',
                "company_id = '" + companyId + "' && field_key = 'logo'",
                '-created',
                1,
              )
              if (t4Assets && t4Assets.length > 0 && t4Assets[0].getString('file')) {
                rawFixedData['logo'] = $app.fileUrl(t4Assets[0], t4Assets[0].getString('file'))
              }
            } catch (t4AssetErr) {
              safeLogWarn('Aviso ao buscar logo em template_assets', String(t4AssetErr))
            }
          }
          // Fallback 3: logo da própria empresa (coleção companies)
          if (companyId && !rawFixedData['logo']) {
            try {
              var t4CompRec = $app.findFirstRecordByFilter('companies', "id = '" + companyId + "'")
              if (t4CompRec && t4CompRec.getString('logo')) {
                rawFixedData['logo'] = $app.fileUrl(t4CompRec, t4CompRec.getString('logo'))
              }
            } catch (t4CompErr) {
              safeLogWarn('Aviso ao buscar logo da empresa', String(t4CompErr))
            }
          }
        }
      } catch (logoFixErr) {
        safeLogWarn('Aviso ao garantir logo no fixed_data do template 4', String(logoFixErr))
      }

      // =========================================================================
      // MAPEADOR SEMÂNTICO DE VARIÁVEIS DINÂMICAS DO CONTRATO EXTERNO
      // =========================================================================
      function normalizeSemanticStr(str) {
        if (!str || typeof str !== 'string') return ''
        var s = str.trim().toLowerCase()
        s = s
          .replace(/[áàâãä]/g, 'a')
          .replace(/[éèêë]/g, 'e')
          .replace(/[íìîï]/g, 'i')
          .replace(/[óòôõö]/g, 'o')
          .replace(/[úùûü]/g, 'u')
          .replace(/[ç]/g, 'c')
          .replace(/[ñ]/g, 'n')
        s = s.replace(/[\-_.:\/\\()\[\]]/g, ' ')
        s = s.replace(/\s+/g, ' ').trim()
        return s
      }

      var SEMANTIC_STOPWORDS = {
        de: true,
        do: true,
        da: true,
        dos: true,
        das: true,
        em: true,
        no: true,
        na: true,
        nos: true,
        nas: true,
        para: true,
        por: true,
        com: true,
        of: true,
        in: true,
        on: true,
        for: true,
        with: true,
        at: true,
        to: true,
        o: true,
        a: true,
        os: true,
        as: true,
        um: true,
        uma: true,
        uns: true,
        umas: true,
        the: true,
        an: true,
      }

      function getSemanticTokenList(str) {
        var norm = normalizeSemanticStr(str)
        if (!norm) return []
        var rawTokens = norm.split(' ')
        var tokens = []
        for (var i = 0; i < rawTokens.length; i++) {
          var t = rawTokens[i]
          if (t && !SEMANTIC_STOPWORDS[t]) {
            tokens.push(t)
          }
        }
        return tokens
      }

      // Função auxiliar para resolução de caminhos com dot-notation (ex: financial.total_investment, sizing.kit_power_kwp)
      function getValueByPath(obj, path) {
        if (!obj || !path || typeof path !== 'string') return undefined
        var parts = path.split('.')
        var curr = obj
        for (var pi = 0; pi < parts.length; pi++) {
          var p = parts[pi]
          if (curr === null || curr === undefined || typeof curr !== 'object') return undefined
          curr = curr[p]
        }
        return curr
      }

      // -------------------------------------------------------------------------
      // BUSCA DE REGISTROS ATUAIS NO BANCO (Lead, Negotiation, Sizing, Financial)
      // Quando a requisição for regeneração/update de proposta existente (externalId
      // ou proposal_id presente no banco), lemos os dados ATUAIS das coleções reais
      // do CRM (proposals, negotiations, leads, users) em vez de confiar apenas no
      // payload estático enviado no momento da criação/edição.
      // Se algum dado não existir no banco, usamos o raw* correspondente como fallback.
      // -------------------------------------------------------------------------
      let existingProposalRec = null
      let existingNegotiationRec = null
      let existingLeadRec = null
      let existingOwnerRec = null

      const targetProposalId = externalId || body.proposal_id || body.proposalNumber || ''
      if (targetProposalId) {
        try {
          existingProposalRec = $app.findFirstRecordByFilter(
            'proposals',
            "id = '" + targetProposalId + "'",
          )
        } catch (_) {}
      }

      const targetNegotiationId =
        (existingProposalRec && existingProposalRec.getString('negotiation_id')) ||
        body.negotiation_id ||
        (body.negotiation && body.negotiation.id) ||
        ''
      if (targetNegotiationId) {
        try {
          existingNegotiationRec = $app.findFirstRecordByFilter(
            'negotiations',
            "id = '" + targetNegotiationId + "'",
          )
        } catch (_) {}
      }

      const targetLeadId =
        (existingNegotiationRec && existingNegotiationRec.getString('lead_id')) ||
        (body.lead && body.lead.id) ||
        ''
      if (targetLeadId) {
        try {
          existingLeadRec = $app.findFirstRecordByFilter('leads', "id = '" + targetLeadId + "'")
        } catch (_) {}
      }

      const targetOwnerId =
        (existingNegotiationRec && existingNegotiationRec.getString('owner_id')) || ''
      if (targetOwnerId) {
        try {
          existingOwnerRec = $app.findFirstRecordByFilter('users', "id = '" + targetOwnerId + "'")
        } catch (_) {}
      }

      // Snapshot e calc_snapshot gravados na proposta atual
      let propSnapshotData = {}
      let propCalcSnapshot = {}
      if (existingProposalRec) {
        try {
          const rawS = existingProposalRec.get('snapshot_data')
          if (typeof rawS === 'string') propSnapshotData = JSON.parse(rawS)
          else if (rawS && typeof rawS === 'object') propSnapshotData = rawS
        } catch (_) {}
        try {
          const rawC = existingProposalRec.get('calc_snapshot')
          if (typeof rawC === 'string') propCalcSnapshot = JSON.parse(rawC)
          else if (rawC && typeof rawC === 'object') propCalcSnapshot = rawC
        } catch (_) {}
      }

      // Sizing gravado na negociação
      let negSizingData = {}
      if (existingNegotiationRec) {
        try {
          const rawSz = existingNegotiationRec.get('sizing')
          if (typeof rawSz === 'string') negSizingData = JSON.parse(rawSz)
          else if (rawSz && typeof rawSz === 'object') negSizingData = rawSz
        } catch (_) {}
      }

      // Extrair objetos raw enviados pelo body como baseline / fallback
      const rawLeadInput = body.lead || {}
      const rawNegotiationInput = body.negotiation || {}
      const rawSizingInput = body.sizing || {}
      const rawFinancialInput = body.financial || {}

      // Resolver objeto rawLead: dados do registro 'leads' do banco sobrepostos com fallback do body
      const rawLead = Object.assign({}, rawLeadInput)
      if (existingLeadRec) {
        const dbLeadName = existingLeadRec.getString('name')
        const dbLeadDoc = existingLeadRec.getString('document')
        const dbLeadEmail = existingLeadRec.getString('email')
        const dbLeadPhone = existingLeadRec.getString('phone')
        if (dbLeadName) rawLead.name = dbLeadName
        if (dbLeadDoc) {
          rawLead.document = dbLeadDoc
          rawLead.cpf_cnpj = dbLeadDoc
        }
        if (dbLeadEmail) rawLead.email = dbLeadEmail
        if (dbLeadPhone) {
          rawLead.phone = dbLeadPhone
          rawLead.whatsapp = dbLeadPhone
        }
      }
      if (existingNegotiationRec) {
        const dbNegAddr = existingNegotiationRec.getString('address')
        const dbNegCity = existingNegotiationRec.getString('city')
        const dbNegState = existingNegotiationRec.getString('state')
        if (dbNegAddr && !rawLead.address) rawLead.address = dbNegAddr
        if (dbNegCity && !rawLead.city) rawLead.city = dbNegCity
        if (dbNegState && !rawLead.state) rawLead.state = dbNegState
      }

      const leadDoc = rawLead.document || rawLead.cpf_cnpj || rawLead.cpf || rawLead.cnpj || ''
      const leadPhone = rawLead.phone || rawLead.whatsapp || rawLead.telefone || ''
      const leadName = rawLead.name || rawLead.client_name || 'Cliente'
      const leadEmail = rawLead.email || ''
      const leadAddress = rawLead.address || rawLead.endereco || ''

      // Resolver objeto rawNegotiation: dados de 'negotiations' e 'proposals' atuais
      const rawNegotiation = Object.assign({}, rawNegotiationInput)
      if (existingNegotiationRec) {
        rawNegotiation.id = existingNegotiationRec.id
        if (existingNegotiationRec.getString('title')) {
          rawNegotiation.title = existingNegotiationRec.getString('title')
        }
        if (existingNegotiationRec.getInt('avg_consumption')) {
          rawNegotiation.avg_consumption = existingNegotiationRec.getInt('avg_consumption')
        }
      }
      if (existingProposalRec) {
        rawNegotiation.proposal_number = existingProposalRec.id
        const valDateStr = existingProposalRec.getString('validity_date')
        if (valDateStr) {
          rawNegotiation.validity_date = valDateStr
          rawNegotiation.validity = valDateStr
        }
        const payTerms = existingProposalRec.getString('payment_terms')
        if (payTerms) {
          rawNegotiation.payment_terms = payTerms
        }
        const propNotes = existingProposalRec.getString('notes')
        if (propNotes !== undefined && propNotes !== null) {
          rawNegotiation.notes = propNotes
        }
      }

      // Resolver objeto rawSizing: negSizingData do banco mesclado com snapshot_data.sizing e body
      const rawSizing = Object.assign(
        {},
        propSnapshotData.sizing || {},
        negSizingData || {},
        rawSizingInput,
      )
      // Garantir campos prioritários da negociação / sizing gravados no banco
      if (existingNegotiationRec) {
        const dbAvgCons = existingNegotiationRec.getInt('avg_consumption')
        if (dbAvgCons && !rawSizing.avg_consumption) {
          rawSizing.avg_consumption = dbAvgCons
        }
        const dbConc = existingNegotiationRec.getString('concessionaire')
        if (dbConc && !rawSizing.concessionaire) {
          rawSizing.concessionaire = dbConc
        }
        const dbCat = existingNegotiationRec.getString('consumer_category')
        if (dbCat && !rawSizing.consumer_category) {
          rawSizing.consumer_category = dbCat
        }
        const dbSim = existingNegotiationRec.getFloat('simultaneity_factor')
        if (dbSim && !rawSizing.simultaneity_factor) {
          rawSizing.simultaneity_factor = dbSim
        }
      }

      // Resolver objeto rawFinancial: dados financeiros atuais gravados em proposals e calc_snapshot
      const rawFinancial = Object.assign(
        {},
        propSnapshotData.financial || {},
        propSnapshotData.financialProjection || {},
        rawFinancialInput,
      )
      if (existingProposalRec) {
        const dbTotalVal = existingProposalRec.getFloat('total_value')
        const dbPrice = existingProposalRec.getFloat('price')
        const dbDiscount = existingProposalRec.getFloat('discount_amount')
        const dbHasFinancing = existingProposalRec.getBool('has_financing')

        if (dbTotalVal > 0) {
          rawFinancial.total_investment = dbTotalVal
          rawFinancial.investment = dbTotalVal
          rawFinancial.price = dbTotalVal
          rawFinancial.total_value = dbTotalVal
          rawFinancial.sale_price = dbTotalVal
        }
        if (dbPrice > 0) {
          rawFinancial.subtotal = dbPrice
        }
        if (dbDiscount !== null && dbDiscount !== undefined) {
          rawFinancial.discount_amount = dbDiscount
        }
        rawFinancial.has_financing = dbHasFinancing
        rawFinancial.contempla_financiamento = dbHasFinancing
      }
      // Se houver calc_snapshot no banco, enriquecer dados derivados (savings_25_years, payback, tir, múltiplo)
      if (propCalcSnapshot && typeof propCalcSnapshot === 'object') {
        if (propCalcSnapshot.savings_25_years && !rawFinancial.savings_25_years) {
          rawFinancial.savings_25_years = propCalcSnapshot.savings_25_years
          rawFinancial.total_savings_25y = propCalcSnapshot.savings_25_years
        }
        if (propCalcSnapshot.payback_years && !rawFinancial.payback_years) {
          rawFinancial.payback_years = propCalcSnapshot.payback_years
          rawFinancial.payback = propCalcSnapshot.payback_years
        }
        if (propCalcSnapshot.tir_pct && !rawFinancial.tir_pct) {
          rawFinancial.tir_pct = propCalcSnapshot.tir_pct
        }
        if (propCalcSnapshot.investment_multiple && !rawFinancial.investment_multiple) {
          rawFinancial.investment_multiple = propCalcSnapshot.investment_multiple
        }
        if (propCalcSnapshot.savings_projection_table && !rawFinancial.savings_projection_table) {
          rawFinancial.savings_projection_table = propCalcSnapshot.savings_projection_table
        }
        if (propCalcSnapshot.annual_tariff_adjustment !== undefined) {
          rawFinancial.annual_tariff_adjustment = propCalcSnapshot.annual_tariff_adjustment
        }
        if (propCalcSnapshot.annual_degradation !== undefined) {
          rawFinancial.annual_degradation = propCalcSnapshot.annual_degradation
        }
      }

      // Resolver nome do consultor responsável
      // O fallback genérico do frontend ("Consultor Elektra") NÃO conta como nome
      // real: nesse caso buscamos o nome verdadeiro do dono da negociação no banco.
      var isGenericConsultantName = function (v) {
        if (!v || typeof v !== 'string') return true
        var normC = String(v)
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .trim()
        return normC === '' || normC === 'consultor elektra'
      }
      let consultantName = isGenericConsultantName(rawNegotiation.consultant_name)
        ? ''
        : String(rawNegotiation.consultant_name).trim()
      if (isGenericConsultantName(consultantName) && rawNegotiation.seller_name) {
        consultantName = String(rawNegotiation.seller_name).trim()
      }
      let proposalNumber = rawNegotiation.proposal_number || externalId || ''
      let proposalDate = rawNegotiation.proposal_date || ''
      let proposalCreatedRaw = null

      if (existingProposalRec) {
        proposalCreatedRaw = existingProposalRec.getString('created')
      }
      if (existingOwnerRec && !consultantName) {
        consultantName = existingOwnerRec.getString('name') || ''
      }

      if (!consultantName && e.auth) {
        consultantName = e.auth.getString('name') || ''
      }
      if (!consultantName) {
        consultantName = 'Consultor Elektra'
      }

      // Formatar proposal_date (dd/mm/aaaa)
      if (!proposalDate) {
        const dObj = proposalCreatedRaw ? new Date(proposalCreatedRaw) : new Date()
        const dayStr = String(dObj.getDate()).padStart(2, '0')
        const monStr = String(dObj.getMonth() + 1).padStart(2, '0')
        const yearStr = dObj.getFullYear()
        proposalDate = dayStr + '/' + monStr + '/' + yearStr
      }

      // Extração robusta de dias de validade (NÚMERO DE DIAS)
      function parseValidityDays(rawVal, baseCreated) {
        if (rawVal === undefined || rawVal === null || rawVal === '') return 10
        if (typeof rawVal === 'number' && rawVal > 0) return Math.round(rawVal)
        var s = String(rawVal).trim()
        var mNum = s.match(/^(\d+)\s*(?:dias?|d)?$/i)
        if (mNum) {
          var n = parseInt(mNum[1], 10)
          if (n > 0) return n
        }
        var mIso = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
        if (mIso) {
          var tDate = new Date(s)
          var bDate = baseCreated ? new Date(baseCreated) : new Date()
          if (!isNaN(tDate.getTime()) && !isNaN(bDate.getTime())) {
            var diff = Math.round((tDate.getTime() - bDate.getTime()) / (1000 * 60 * 60 * 24))
            if (diff > 0) return diff
          }
        }
        var mBr = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/)
        if (mBr) {
          var d = parseInt(mBr[1], 10)
          var m = parseInt(mBr[2], 10) - 1
          var y = parseInt(mBr[3], 10)
          var tDate2 = new Date(y, m, d)
          var bDate2 = baseCreated ? new Date(baseCreated) : new Date()
          if (!isNaN(tDate2.getTime()) && !isNaN(bDate2.getTime())) {
            var diff2 = Math.round((tDate2.getTime() - bDate2.getTime()) / (1000 * 60 * 60 * 24))
            if (diff2 > 0) return diff2
          }
        }
        var mAny = s.match(/(\d+)/)
        if (mAny) {
          var c = parseInt(mAny[1], 10)
          if (c > 0 && c <= 365) return c
        }
        return 10
      }

      const rawValidityVal =
        rawNegotiation.validity_days !== undefined
          ? rawNegotiation.validity_days
          : rawNegotiation.validity || rawNegotiation.validity_date || ''
      const validityDays = parseValidityDays(rawValidityVal, proposalCreatedRaw)

      // Extração robusta de geração estimada (kwh) com fallback
      const kitPower = Number(rawSizing.kit_power_kwp || rawSizing.power_kwp || rawSizing.kwp || 0)
      let estGen = Number(
        rawSizing.estimated_monthly_generation ||
          rawSizing.monthly_generation ||
          rawSizing.generation_kwh ||
          0,
      )

      if (estGen <= 0) {
        var monthsList = [
          'jan',
          'feb',
          'mar',
          'apr',
          'may',
          'jun',
          'jul',
          'aug',
          'sep',
          'oct',
          'nov',
          'dec',
        ]
        var mSum = 0
        var mCount = 0
        for (var mi = 0; mi < monthsList.length; mi++) {
          var mVal = Number(rawSizing[monthsList[mi]])
          if (!isNaN(mVal) && mVal > 0) {
            mSum += mVal
            mCount++
          }
        }
        if (mCount > 0) {
          estGen = Number((mSum / mCount).toFixed(1))
        } else if (kitPower > 0) {
          // Fallback potência * HSP(4.5) * 30 * 0.8
          estGen = Number((kitPower * 4.5 * 30 * 0.8).toFixed(1))
        }
      }

      const avgCons = Number(
        rawSizing.avg_consumption ||
          rawSizing.average_consumption ||
          rawSizing.monthly_consumption ||
          rawSizing.consumption_kwh ||
          rawNegotiation.avg_consumption ||
          0,
      )

      const modQty = Number(
        rawSizing.module_qty || rawSizing.module_quantity || rawSizing.modules_count || 0,
      )

      // 7. Cobertura do consumo (%)
      let consumptionCoveragePct = 0
      if (avgCons > 0 && estGen > 0) {
        consumptionCoveragePct = Number(((estGen / avgCons) * 100).toFixed(1))
      }

      // 8. Área ocupada (m²)
      let moduleUnitArea = 2.58 // padrão ~2.58 m²
      const selectedModId = rawSizing.selected_module_id || ''
      if (selectedModId) {
        try {
          const modRec = $app.findFirstRecordByFilter('pv_modules', "id = '" + selectedModId + "'")
          if (modRec) {
            let h = modRec.getFloat('height') || 0
            let w = modRec.getFloat('width') || 0
            if (h > 10) h = h / 1000
            if (w > 10) w = w / 1000
            if (h > 0 && w > 0) {
              moduleUnitArea = h * w
            }
          }
        } catch (_) {}
      }
      const occupiedAreaM2 = modQty > 0 ? Number((moduleUnitArea * modQty).toFixed(1)) : 0

      // 8b. Equipamentos REAIS do catálogo: o frontend pode enviar linhas genéricas
      // ("Módulo Fotovoltaico" / "Alta Eficiência" e "Inversor Solar" / "Inversor de
      // Conexão à Rede") quando o pricing_data não estava carregado no momento da
      // geração. Aqui reconstruímos módulo e inversores a partir dos registros reais
      // do catálogo (pv_modules / pv_inverters) usando os ids presentes no payload,
      // preservando os demais itens (insumos) que já vieram com nome real.
      var normEquipKey = function (v) {
        return String(v || '')
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .trim()
      }
      var GENERIC_MODULE_ITEM = 'modulo fotovoltaico'
      var GENERIC_MODULE_SPEC = 'alta eficiencia'
      var GENERIC_INVERTER_ITEM = 'inversor solar'
      var GENERIC_INVERTER_SPEC = 'inversor de conexao a rede'

      var incomingEquipments = Array.isArray(rawSizing.equipments) ? rawSizing.equipments : []
      var catalogModuleRec = null
      if (selectedModId) {
        try {
          catalogModuleRec = $app.findFirstRecordByFilter(
            'pv_modules',
            "id = '" + selectedModId + "'",
          )
        } catch (_) {}
      }
      var realModuleEntry = null
      if (catalogModuleRec) {
        var cmBrand = String(catalogModuleRec.getString('brand') || '').trim()
        var cmName = String(catalogModuleRec.getString('name') || '').trim()
        var cmPower = catalogModuleRec.getFloat('power') || 0
        var cmFrame = String(catalogModuleRec.getString('frame') || '').trim()
        var cmItemName = cmName || cmBrand || ''
        if (cmBrand && cmName && normEquipKey(cmName).indexOf(normEquipKey(cmBrand)) === -1) {
          cmItemName = cmBrand + ' ' + cmName
        }
        var cmSpecParts = []
        if (cmPower > 0) cmSpecParts.push(cmPower + 'W')
        if (cmFrame) cmSpecParts.push('Frame: ' + cmFrame)
        var cmWarranty =
          String(catalogModuleRec.getString('warranty_manufacturing') || '').trim() ||
          String(catalogModuleRec.getString('warranty') || '').trim() ||
          '25 anos'
        realModuleEntry = {
          item: cmItemName,
          specification: cmSpecParts.join(' · '),
          quantity: String(modQty > 0 ? modQty : 1),
          warranty: cmWarranty,
        }
      }
      var realInverterEntries = []
      var sizingInvList = Array.isArray(rawSizing.inverters) ? rawSizing.inverters : []
      for (var eqIi = 0; eqIi < sizingInvList.length; eqIi++) {
        var invEntryRaw = sizingInvList[eqIi]
        var invIdRaw = ''
        var invQtyRaw = 1
        if (typeof invEntryRaw === 'string') {
          invIdRaw = invEntryRaw
        } else if (invEntryRaw && typeof invEntryRaw === 'object') {
          invIdRaw = invEntryRaw.id || invEntryRaw.inverter_id || ''
          invQtyRaw = Number(invEntryRaw.qty || invEntryRaw.quantity || 1) || 1
        }
        if (!invIdRaw) continue
        var invRecEquip = null
        try {
          invRecEquip = $app.findFirstRecordByFilter('pv_inverters', "id = '" + invIdRaw + "'")
        } catch (_) {}
        if (!invRecEquip) continue
        var ciBrand = String(invRecEquip.getString('brand') || '').trim()
        var ciName = String(invRecEquip.getString('name') || '').trim()
        var ciPower = invRecEquip.getFloat('power') || 0
        var ciType = String(invRecEquip.getString('type') || '').trim()
        var ciItemName = ciName || ciBrand || ''
        if (ciBrand && ciName && normEquipKey(ciName).indexOf(normEquipKey(ciBrand)) === -1) {
          ciItemName = ciBrand + ' ' + ciName
        }
        var ciSpecParts = []
        if (ciPower > 0) ciSpecParts.push(ciPower + ' kW')
        if (ciType) ciSpecParts.push(ciType)
        realInverterEntries.push({
          item: ciItemName,
          specification: ciSpecParts.join(' · '),
          quantity: String(invQtyRaw),
          warranty: String(invRecEquip.getString('warranty') || '').trim() || '10 anos',
        })
      }
      // Leitura do estilo de lista de equipamentos (pricing.equipment_list_style)
      var activeEquipmentListStyle = 'full'
      if (companyProposalSettingsRecord) {
        var pPricing = companyProposalSettingsRecord.get('pricing')
        if (typeof pPricing === 'string') {
          try {
            pPricing = JSON.parse(pPricing)
          } catch (_) {}
        }
        if (pPricing && typeof pPricing === 'object' && pPricing.equipment_list_style) {
          activeEquipmentListStyle = String(pPricing.equipment_list_style).toLowerCase()
        }
      }

      // Função auxiliar para montar a lista de equipamentos de acordo com o estilo configurado:
      // - "compact": apenas módulos e inversores
      // - "full": módulos + inversores + insumos detalhados
      // - "generic": módulos + inversores + UM item genérico ("Proteção e materiais complementares" / "Incluso na proposta")
      function formatEquipmentsByStyle(style, moduleEntry, inverterEntries, otherEntries) {
        var res = []
        if (moduleEntry) res.push(moduleEntry)
        for (var mInv = 0; mInv < inverterEntries.length; mInv++) {
          res.push(inverterEntries[mInv])
        }

        if (style === 'compact') {
          return res
        }

        if (style === 'generic') {
          res.push({
            item: 'Proteção e materiais complementares',
            specification: 'Incluso na proposta',
            quantity: '1 conjunto',
            warranty: 'Conforme fabricante',
          })
          return res
        }

        // Default: "full" (ou qualquer outro valor)
        for (var mOth = 0; mOth < otherEntries.length; mOth++) {
          var oEnt = otherEntries[mOth] || {}
          var oName = normEquipKey(oEnt.item)
          if (oName === 'potencia instalada') continue
          res.push(oEnt)
        }
        return res
      }

      var nonCoreEntries = []
      for (var eqOi = 0; eqOi < incomingEquipments.length; eqOi++) {
        var incEntry = incomingEquipments[eqOi] || {}
        var incName = normEquipKey(incEntry.item)
        var incSpec = normEquipKey(incEntry.specification)
        if (incName === 'potencia instalada') continue
        var isModuleRow =
          incName === GENERIC_MODULE_ITEM ||
          incSpec === GENERIC_MODULE_SPEC ||
          (realModuleEntry && incName === normEquipKey(realModuleEntry.item))
        var isInverterRow = incName === GENERIC_INVERTER_ITEM || incSpec === GENERIC_INVERTER_SPEC
        var isDupInverter = false
        for (var eqDi = 0; eqDi < realInverterEntries.length; eqDi++) {
          if (incName === normEquipKey(realInverterEntries[eqDi].item)) {
            isDupInverter = true
            break
          }
        }
        if (!isModuleRow && !isInverterRow && !isDupInverter) {
          nonCoreEntries.push(incEntry)
        }
      }

      var finalEquipments = []
      var omitEquipments = activeEquipmentListStyle === 'none'
      if (omitEquipments) {
        // Estilo "none": não enviar lista de equipamentos ao Gerador
        finalEquipments = []
      } else if (realModuleEntry || realInverterEntries.length > 0) {
        finalEquipments = formatEquipmentsByStyle(
          activeEquipmentListStyle,
          realModuleEntry,
          realInverterEntries,
          nonCoreEntries,
        )
      } else {
        // Fallback caso não haja catálogo vinculado
        var filteredIncoming = []
        for (var fi = 0; fi < incomingEquipments.length; fi++) {
          var fEntry = incomingEquipments[fi] || {}
          if (normEquipKey(fEntry.item) !== 'potencia instalada') {
            filteredIncoming.push(fEntry)
          }
        }
        finalEquipments = filteredIncoming
      }
      // Substitui o array de equipamentos no payload pelo reconstruído
      if (omitEquipments) {
        // Estilo "none": omite completamente o campo equipments do payload
        delete rawSizing.equipments
      } else {
        rawSizing.equipments = finalEquipments
      }
      var resolvedCommercialConditions =
        rawNegotiation.commercial_conditions || rawSizing.commercial_conditions || []

      // Financeiro e novos cálculos
      const totInv = Number(
        rawFinancial.total_investment ||
          rawFinancial.investment ||
          rawFinancial.price ||
          rawFinancial.total_value ||
          rawFinancial.sale_price ||
          0,
      )
      const monSav = Number(
        rawFinancial.monthly_savings ||
          rawFinancial.economy_monthly ||
          rawFinancial.estimated_monthly_savings ||
          0,
      )
      const pbYears = Number(
        rawFinancial.payback_years !== undefined
          ? rawFinancial.payback_years
          : rawFinancial.payback !== undefined
            ? rawFinancial.payback
            : 0,
      )
      const pbMonths = Number(
        rawFinancial.payback_months !== undefined
          ? rawFinancial.payback_months
          : pbYears
            ? Math.round(pbYears * 12)
            : 0,
      )
      const annSav = Number(
        rawFinancial.annual_savings !== undefined
          ? rawFinancial.annual_savings
          : rawFinancial.yearly_savings !== undefined
            ? rawFinancial.yearly_savings
            : monSav * 12,
      )

      // 12. Economia 25 anos (R$) - garantia de consistência
      const sav25y = Number(
        rawFinancial.savings_25_years !== undefined
          ? rawFinancial.savings_25_years
          : rawFinancial.total_savings_25y !== undefined
            ? rawFinancial.total_savings_25y
            : annSav * 25,
      )

      // 9. CO2 evitado (toneladas/ano): geração mensal * 12 * 0.0385 / 1000
      const BRAZIL_GRID_EMISSION_FACTOR = 0.0000385
      const co2AvoidedTon =
        estGen > 0 ? Number((estGen * 12 * BRAZIL_GRID_EMISSION_FACTOR).toFixed(2)) : 0

      // 10. Múltiplo do investimento: savings_25_years ÷ total_investment
      let investmentMultiple = 0
      if (totInv > 0 && sav25y > 0) {
        investmentMultiple = Number((sav25y / totInv).toFixed(1))
      }

      // 11. TIR anual (%) via bisseção sobre fluxo: -totInv no ano 0, annSav nos anos 1..25
      function calcTirBisect(I0, S, years) {
        if (!I0 || I0 <= 0 || !S || S <= 0) return 0
        if (S * years <= I0) return 0
        function vpl(r) {
          if (r === 0) return S * years - I0
          return -I0 + (S * (1 - Math.pow(1 + r, -years))) / r
        }
        var low = 0.0001
        var high = 5.0
        while (vpl(high) > 0 && high < 50.0) {
          high *= 2
        }
        if (vpl(low) < 0) return 0
        for (var it = 0; it < 100; it++) {
          var mid = (low + high) / 2
          var vm = vpl(mid)
          if (Math.abs(vm) < 1e-6 || (high - low) / 2 < 1e-6) {
            return Number((mid * 100).toFixed(1))
          }
          if (vm > 0) low = mid
          else high = mid
        }
        return Number((((low + high) / 2) * 100).toFixed(1))
      }
      const tirPct = calcTirBisect(totInv, annSav, 25)

      const tariffDetails = rawFinancial.tariff_details || {}
      const tariffRate = Number(
        tariffDetails.total ||
          (Number(tariffDetails.te) || 0) + (Number(tariffDetails.tusd) || 0) ||
          0,
      )

      // Contexto canônico com dados normalizados
      // 13. Array savings_projection com 6 marcos (Anos 1, 5, 10, 15, 20 e 25)
      var savingsProjection = []
      if (
        Array.isArray(rawFinancial.savings_projection) &&
        rawFinancial.savings_projection.length > 0
      ) {
        savingsProjection = rawFinancial.savings_projection
      } else if (annSav > 0) {
        var milestones = [1, 5, 10, 15, 20, 25]
        for (var mIdx = 0; mIdx < milestones.length; mIdx++) {
          var yr = milestones[mIdx]
          savingsProjection.push({
            year: yr,
            label: 'Ano ' + yr,
            annualSavings: Number(annSav.toFixed(2)),
            cumulativeSavings: Number((annSav * yr).toFixed(2)),
          })
        }
      }

      // Contexto canônico com dados normalizados
      const semanticContext = {
        lead: {
          name: leadName,
          email: leadEmail,
          phone: leadPhone,
          whatsapp: leadPhone,
          document: leadDoc,
          cpf_cnpj: leadDoc,
          address: leadAddress,
          city: rawLead.city || rawSizing.city || '',
          state: rawLead.state || rawSizing.state || '',
        },
        negotiation: {
          id: rawNegotiation.id || '',
          title: rawNegotiation.title || '',
          validity: rawNegotiation.validity || rawNegotiation.validity_date || '',
          validity_date: rawNegotiation.validity_date || rawNegotiation.validity || '',
          validity_days: validityDays,
          consultant_name: consultantName,
          proposal_number: proposalNumber,
          proposal_date: proposalDate,
          payment_terms: rawNegotiation.payment_terms || '',
          defined_payment_method: rawNegotiation.defined_payment_method || '',
          accepted_payment_methods: rawNegotiation.accepted_payment_methods || '',
          installation_lead_time: rawNegotiation.installation_lead_time || '',
          notes: rawNegotiation.notes || '',
          description: rawNegotiation.description || '',
          commercial_conditions: resolvedCommercialConditions,
        },
        sizing: {
          kit_power_kwp: kitPower,
          power_kwp: kitPower,
          kwp: kitPower,
          avg_consumption: avgCons,
          average_consumption: avgCons,
          average_monthly_consumption_kwh: avgCons,
          monthly_consumption: avgCons,
          consumption_kwh: avgCons,
          estimated_monthly_generation: estGen,
          monthly_generation: estGen,
          generation_kwh: estGen,
          estimated_generation_kwh: estGen,
          consumption_coverage_pct: consumptionCoveragePct,
          occupied_area_m2: occupiedAreaM2,
          module_qty: modQty,
          module_quantity: modQty,
          modules_count: modQty,
          equipments: finalEquipments,
          commercial_conditions: resolvedCommercialConditions,
          inverters: rawSizing.inverters || [],
          consumer_category: rawSizing.consumer_category || '',
          simultaneity_factor: rawSizing.simultaneity_factor || 0,
          network_type: rawSizing.network_type || rawSizing.grid_type || '',
          roof_type: rawSizing.roof_type || rawSizing.structure_type || '',
          concessionaire: rawSizing.concessionaire || rawSizing.distributor || '',
        },
        financial: {
          total_investment: totInv,
          investment: totInv,
          price: totInv,
          total_value: totInv,
          sale_price: totInv,
          subtotal: rawFinancial.subtotal !== undefined ? rawFinancial.subtotal : totInv,
          discount_amount:
            rawFinancial.discount_amount !== undefined ? rawFinancial.discount_amount : 0,
          has_financing: Boolean(
            rawFinancial.has_financing || rawFinancial.contempla_financiamento,
          ),
          contempla_financiamento: Boolean(
            rawFinancial.has_financing || rawFinancial.contempla_financiamento,
          ),
          monthly_savings: monSav,
          economy_monthly: monSav,
          estimated_monthly_savings: monSav,
          payback_years: pbYears,
          payback_months: pbMonths,
          payback: pbYears,
          annual_savings: annSav,
          yearly_savings: annSav,
          savings_25_years: sav25y,
          total_savings_25y: sav25y,
          investment_multiple: investmentMultiple,
          tir_pct: tirPct,
          co2_avoided_ton: co2AvoidedTon,
          tariff_details: tariffDetails,
          tariff_rate: tariffRate,
          tariff_te: Number(tariffDetails.te || 0),
          tariff_tusd: Number(tariffDetails.tusd || 0),
          savings_projection: savingsProjection,
        },
      }
      if (omitEquipments) {
        // Estilo "none": remover equipments do contexto semântico/enriquecido
        delete semanticContext.sizing.equipments
      }

      // Catálogo Semântico Centralizado
      const SEMANTIC_CONCEPTS = [
        {
          concept: 'kit_power',
          targetCategory: 'sizing',
          targetField: 'kit_power_kwp',
          synonyms: [
            'kit power kwp',
            'kit power',
            'power kwp',
            'power',
            'potencia kit',
            'potencia instalada',
            'potencia do kit',
            'potencia',
            'kwp',
            'system size',
            'tamanho sistema',
            'potencia sistema',
            'potencia gerador',
            'kit potencia',
          ],
          keywords: ['potencia', 'kwp', 'power'],
          negativeKeywords: [
            'geracao',
            'generation',
            'producao',
            'consumo',
            'consumption',
            'inversor',
            'modulo',
          ],
        },
        {
          concept: 'module_qty',
          targetCategory: 'sizing',
          targetField: 'module_qty',
          synonyms: [
            'module qty',
            'module quantity',
            'modules count',
            'module count',
            'modules qty',
            'qtd modulos',
            'quantidade modulos',
            'numero modulos',
            'quant modulos',
            'qtd paineis',
            'quantidade paineis',
            'numero paineis',
            'quant paineis',
            'paineis solares',
            'modulos solares',
            'total modulos',
            'total paineis',
            'modulos',
            'paineis',
            'panels',
            'modules',
          ],
          keywords: [
            'modulo',
            'modulos',
            'painel',
            'paineis',
            'module',
            'modules',
            'panel',
            'panels',
          ],
          negativeKeywords: ['potencia', 'kwp', 'inversor', 'inverter'],
        },

        {
          concept: 'consumption',
          targetCategory: 'sizing',
          targetField: 'avg_consumption',
          synonyms: [
            'avg consumption',
            'average consumption',
            'average monthly consumption',
            'average monthly consumption kwh',
            'average_monthly_consumption_kwh',
            'monthly consumption',
            'consumption kwh',
            'consumo medio',
            'consumo medio mensal',
            'consumo mensal',
            'consumo kwh',
            'consumo',
            'gasto energetico',
            'demanda energia',
            'consumo energia',
            'energy consumption',
            'monthly energy',
            'consumo medio kwh',
            'consumo medio mensal kwh',
          ],
          keywords: ['consumo', 'consumption', 'gasto'],
          negativeKeywords: ['geracao', 'generation', 'economia', 'savings', 'producao'],
        },
        {
          concept: 'generation',
          targetCategory: 'sizing',
          targetField: 'estimated_monthly_generation',
          synonyms: [
            'estimated monthly generation',
            'monthly generation',
            'generation kwh',
            'estimated generation',
            'estimated generation kwh',
            'estimated_generation_kwh',
            'generation estimated kwh',
            'geracao estimada',
            'geracao estimada kwh',
            'geracao media',
            'geracao media mensal',
            'geracao mensal',
            'geracao kwh',
            'geracao',
            'producao estimada',
            'producao mensal',
            'producao energia',
            'estimated production',
            'energy generation',
            'solar generation',
            'geracao solar',
            'geracao mensal estimada kwh',
          ],
          keywords: ['geracao', 'generation', 'producao', 'production'],
          negativeKeywords: ['consumo', 'consumption', 'potencia', 'kwp'],
        },
        {
          concept: 'consumption_coverage',
          targetCategory: 'sizing',
          targetField: 'consumption_coverage_pct',
          synonyms: [
            'consumption coverage pct',
            'consumption coverage',
            'coverage pct',
            'coverage',
            'cobertura consumo pct',
            'cobertura consumo',
            'cobertura percentual',
            'cobertura',
            'percentual cobertura',
            'taxa cobertura',
            'cobertura demanda',
            'energy coverage',
          ],
          keywords: ['cobertura', 'coverage'],
          negativeKeywords: ['area'],
        },
        {
          concept: 'occupied_area',
          targetCategory: 'sizing',
          targetField: 'occupied_area_m2',
          synonyms: [
            'occupied area m2',
            'occupied area',
            'area m2',
            'area',
            'area ocupada m2',
            'area ocupada',
            'area necessaria',
            'area instalacao',
            'area modulos',
            'area paineis',
            'area total modulos',
            'tamanho area',
            'required area',
            'installation area',
          ],
          keywords: ['area', 'ocupada', 'm2'],
          negativeKeywords: ['cobertura', 'co2'],
        },
        {
          concept: 'co2_avoided',
          targetCategory: 'financial',
          targetField: 'co2_avoided_ton',
          synonyms: [
            'co2 avoided ton',
            'co2 avoided',
            'co2 evitado ton',
            'co2 evitado',
            'co2 evitado toneladas',
            'emissoes evitadas',
            'toneladas co2',
            'co2 tons',
            'co2',
            'carbon avoided',
            'carbon offset',
            'reducao co2',
            'carbono evitado',
          ],
          keywords: ['co2', 'carbono', 'carbon', 'evitado'],
          negativeKeywords: [],
        },
        {
          concept: 'investment_multiple',
          targetCategory: 'financial',
          targetField: 'investment_multiple',
          synonyms: [
            'investment multiple',
            'multiplo investimento',
            'multiplo do investimento',
            'multiplo',
            'multiplicador investimento',
            'multiplo retorno',
            'multiple',
            'roi multiple',
          ],
          keywords: ['multiplo', 'multiple'],
          negativeKeywords: ['tir', 'irr'],
        },
        {
          concept: 'tir_pct',
          targetCategory: 'financial',
          targetField: 'tir_pct',
          synonyms: [
            'tir pct',
            'tir',
            'taxa interna retorno',
            'taxa interna de retorno',
            'irr pct',
            'irr',
            'internal rate return',
            'internal rate of return',
            'retorno tir',
            'tir anual',
          ],
          keywords: ['tir', 'irr', 'retorno'],
          negativeKeywords: ['payback', 'meses', 'tempo'],
        },
        {
          concept: 'consultant_name',
          targetCategory: 'negotiation',
          targetField: 'consultant_name',
          synonyms: [
            'consultant name',
            'consultant',
            'seller name',
            'seller',
            'salesperson',
            'representative',
            'consultor',
            'nome consultor',
            'nome do consultor',
            'vendedor',
            'nome vendedor',
            'nome do vendedor',
            'responsavel',
            'consultor responsavel',
            'nome do consultor responsavel',
            'consultor comercial',
          ],
          keywords: ['consultor', 'vendedor', 'consultant', 'seller'],
          negativeKeywords: ['cliente', 'client'],
        },
        {
          concept: 'proposal_number',
          targetCategory: 'negotiation',
          targetField: 'proposal_number',
          synonyms: [
            'proposal number',
            'proposal code',
            'proposal id',
            'numero proposta',
            'codigo proposta',
            'num proposta',
            'nro proposta',
            'numero da proposta',
            'codigo da proposta',
          ],
          keywords: ['proposta', 'numero', 'codigo'],
          negativeKeywords: ['validade', 'data', 'consultor'],
        },
        {
          concept: 'proposal_date',
          targetCategory: 'negotiation',
          targetField: 'proposal_date',
          synonyms: [
            'proposal date',
            'creation date',
            'issue date',
            'data proposta',
            'data da proposta',
            'data emissao',
            'data de emissao',
            'data criacao',
          ],
          keywords: ['data', 'emissao', 'criacao'],
          negativeKeywords: ['validade', 'validity', 'prazo'],
        },
        {
          concept: 'validity_days',
          targetCategory: 'negotiation',
          targetField: 'validity_days',
          synonyms: [
            'validity days',
            'validity in days',
            'dias validade',
            'validade dias',
            'prazo validade dias',
            'validade em dias',
            'dias de validade',
            'numero dias validade',
          ],
          keywords: ['validade', 'dias'],
          negativeKeywords: [],
        },
        {
          concept: 'total_investment',
          targetCategory: 'financial',
          targetField: 'total_investment',
          synonyms: [
            'total investment',
            'investment total',
            'investment',
            'sale price',
            'price',
            'total value',
            'value total',
            'valor total',
            'investimento total',
            'total investimento',
            'investimento',
            'preco venda',
            'preco total',
            'preco',
            'valor sistema',
            'custo total',
            'total cost',
            'system price',
            'valor da proposta',
            'valor proposta',
            'valor total investimento',
          ],
          keywords: ['investimento', 'investment', 'preco', 'price'],
          negativeKeywords: ['economia', 'savings', 'mensal', 'payback', 'retorno'],
        },
        {
          concept: 'monthly_savings',
          targetCategory: 'financial',
          targetField: 'monthly_savings',
          synonyms: [
            'monthly savings',
            'estimated monthly savings',
            'economy monthly',
            'savings monthly',
            'economia mensal',
            'economia estimada',
            'economia media mensal',
            'economia mes',
            'economia',
            'estimated savings',
            'monthly economy',
          ],
          keywords: ['economia', 'savings', 'economy'],
          negativeKeywords: ['25', '25 anos', 'anual', 'annual', 'yearly', 'total'],
        },
        {
          concept: 'savings_25_years',
          targetCategory: 'financial',
          targetField: 'savings_25_years',
          synonyms: [
            'savings 25 years',
            'total savings 25y',
            'savings 25y',
            'total savings',
            'economia 25 anos',
            'economia 25y',
            'economia total 25 anos',
            'economia acumulada',
            'economia 25',
            '25 years savings',
            'savings 25',
          ],
          keywords: ['25', 'acumulada'],
          negativeKeywords: ['mensal', 'anual', 'projecao', 'projection'],
        },
        {
          concept: 'savings_projection',
          targetCategory: 'financial',
          targetField: 'savings_projection',
          synonyms: [
            'savings projection',
            'projecao economia',
            'projecao de economia',
            'savings milestones',
            'projection savings',
            'marcos economia',
            'tabela projecao',
            'projecao 25 anos',
          ],
          keywords: ['projecao', 'projection', 'marcos'],
          negativeKeywords: [],
        },
        {
          concept: 'annual_savings',
          targetCategory: 'financial',
          targetField: 'annual_savings',
          synonyms: [
            'annual savings',
            'yearly savings',
            'economia anual',
            'economia ano',
            'annual economy',
            'yearly economy',
          ],
          keywords: ['anual', 'annual', 'yearly', 'ano'],
          negativeKeywords: ['mensal', '25'],
        },
        {
          concept: 'payback_years',
          targetCategory: 'financial',
          targetField: 'payback_years',
          synonyms: [
            'payback years',
            'payback',
            'tempo retorno',
            'prazo retorno',
            'retorno investimento',
            'payback anos',
            'anos retorno',
            'tempo de retorno',
            'retorno',
          ],
          keywords: ['payback', 'retorno'],
          negativeKeywords: ['meses', 'months'],
        },
        {
          concept: 'payback_months',
          targetCategory: 'financial',
          targetField: 'payback_months',
          synonyms: [
            'payback months',
            'payback meses',
            'tempo retorno meses',
            'retorno meses',
            'meses retorno',
          ],
          keywords: ['payback', 'retorno'],
          negativeKeywords: [],
        },
        {
          concept: 'tariff',
          targetCategory: 'financial',
          targetField: 'tariff_rate',
          synonyms: [
            'tariff rate',
            'tariff',
            'tarifa',
            'tarifa energia',
            'valor tarifa',
            'tarifa concessionaria',
            'energy tariff',
            'tariff value',
          ],
          keywords: ['tarifa', 'tariff'],
          negativeKeywords: [],
        },
        {
          concept: 'lead_name',
          targetCategory: 'lead',
          targetField: 'name',
          synonyms: [
            'client name',
            'customer name',
            'lead name',
            'client',
            'customer',
            'lead',
            'nome cliente',
            'cliente',
            'nome do cliente',
            'nome titular',
            'titular',
            'nome consumidor',
            'consumidor',
          ],
          keywords: ['cliente', 'client', 'customer', 'titular', 'consumidor'],
          negativeKeywords: ['empresa', 'company'],
        },
        {
          concept: 'lead_document',
          targetCategory: 'lead',
          targetField: 'document',
          synonyms: [
            'client document',
            'document',
            'cpf cnpj',
            'cpf',
            'cnpj',
            'documento cliente',
            'documento titular',
            'doc titular',
            'cpf titular',
            'cnpj titular',
            'identificacao',
          ],
          keywords: ['cpf', 'cnpj', 'documento', 'document'],
          negativeKeywords: [],
        },
        {
          concept: 'lead_phone',
          targetCategory: 'lead',
          targetField: 'phone',
          synonyms: [
            'phone',
            'whatsapp',
            'telephone',
            'mobile',
            'celular',
            'telefone',
            'telefone cliente',
            'whatsapp cliente',
            'contato cliente',
            'contato',
          ],
          keywords: ['telefone', 'phone', 'whatsapp', 'celular', 'contato'],
          negativeKeywords: [],
        },
        {
          concept: 'lead_email',
          targetCategory: 'lead',
          targetField: 'email',
          synonyms: [
            'email',
            'client email',
            'customer email',
            'e mail',
            'email cliente',
            'e mail cliente',
            'correio eletronico',
          ],
          keywords: ['email', 'mail'],
          negativeKeywords: [],
        },
        {
          concept: 'address',
          targetCategory: 'lead',
          targetField: 'address',
          synonyms: [
            'address',
            'endereco',
            'full address',
            'endereco completo',
            'local instalacao',
            'endereco instalacao',
            'installation address',
            'localizacao',
          ],
          keywords: ['endereco', 'address', 'instalacao', 'local'],
          negativeKeywords: [],
        },
        {
          concept: 'city',
          targetCategory: 'lead',
          targetField: 'city',
          synonyms: ['city', 'cidade', 'municipio'],
          keywords: ['cidade', 'city', 'municipio'],
          negativeKeywords: [],
        },
        {
          concept: 'state',
          targetCategory: 'lead',
          targetField: 'state',
          synonyms: ['state', 'estado', 'uf'],
          keywords: ['estado', 'state', 'uf'],
          negativeKeywords: [],
        },
        {
          concept: 'validity',
          targetCategory: 'negotiation',
          targetField: 'validity',
          synonyms: [
            'validity',
            'validity date',
            'validade',
            'data validade',
            'validade proposta',
            'prazo validade',
            'expiration date',
          ],
          keywords: ['validade', 'validity'],
          negativeKeywords: [],
        },
        {
          concept: 'installation_lead_time',
          targetCategory: 'negotiation',
          targetField: 'installation_lead_time',
          synonyms: [
            'installation lead time',
            'lead time',
            'prazo instalacao',
            'prazo execucao',
            'tempo instalacao',
            'tempo execucao',
            'delivery time',
          ],
          keywords: ['prazo', 'lead time'],
          negativeKeywords: ['validade'],
        },
        {
          concept: 'payment_terms',
          targetCategory: 'negotiation',
          targetField: 'payment_terms',
          synonyms: [
            'payment terms',
            'condicoes pagamento',
            'forma pagamento',
            'condicao pagamento',
            'formas pagamento aceitas',
            'pagamento',
            'payment method',
            'defined payment method',
          ],
          keywords: ['pagamento', 'payment'],
          negativeKeywords: [],
        },
        {
          concept: 'concessionaire',
          targetCategory: 'sizing',
          targetField: 'concessionaire',
          synonyms: [
            'concessionaire',
            'distributor',
            'distribuidora',
            'concessionaria',
            'concessionaria energia',
            'utility company',
          ],
          keywords: ['concessionaria', 'distribuidora', 'utility'],
          negativeKeywords: [],
        },
        {
          concept: 'consumer_category',
          targetCategory: 'sizing',
          targetField: 'consumer_category',
          synonyms: [
            'consumer category',
            'categoria consumo',
            'categoria consumidor',
            'tipo consumidor',
            'classe consumo',
            'consumer type',
          ],
          keywords: ['categoria', 'classe'],
          negativeKeywords: [],
        },
        {
          concept: 'equipments',
          targetCategory: 'sizing',
          targetField: 'equipments',
          synonyms: [
            'equipments',
            'equipamentos',
            'equipamentos especificados',
            'tabela equipamentos',
            'lista equipamentos',
            'equipment list',
            'equipments list',
            'itens kit',
            'kit equipamentos',
          ],
          keywords: ['equipamentos', 'equipments', 'equipamento'],
          negativeKeywords: ['condicoes', 'comerciais', 'pagamento'],
        },
        {
          concept: 'commercial_conditions',
          targetCategory: 'negotiation',
          targetField: 'commercial_conditions',
          synonyms: [
            'commercial conditions',
            'condicoes comerciais',
            'condicoes',
            'tabela condicoes comerciais',
            'tabela condicoes',
            'termos comerciais',
            'commercial terms',
          ],
          keywords: ['condicoes', 'comerciais', 'commercial', 'conditions'],
          negativeKeywords: ['equipamentos', 'equipments'],
        },
        {
          concept: 'trees_equivalent',
          targetCategory: 'financial',
          targetField: 'trees_equivalent',
          synonyms: [
            'trees equivalent',
            'trees_equivalent',
            'trees planted',
            'arvores equivalentes',
            'arvores preservadas',
            'arvores plantadas',
            'arvores',
            'trees',
            'preservacao arvores',
          ],
          keywords: ['arvores', 'arvore', 'trees', 'tree'],
          negativeKeywords: [],
        },
      ]
      function resolveSemanticValue(rawKey) {
        if (!rawKey || typeof rawKey !== 'string') return { resolved: false }
        var normKey = normalizeSemanticStr(rawKey)
        var keyTokens = getSemanticTokenList(rawKey)

        // (a) Correspondência exata em qualquer categoria
        var cats = ['lead', 'sizing', 'financial', 'negotiation']
        for (var ci = 0; ci < cats.length; ci++) {
          var cName = cats[ci]
          var cObj = semanticContext[cName]
          if (
            cObj &&
            cObj[rawKey] !== undefined &&
            cObj[rawKey] !== null &&
            (typeof cObj[rawKey] === 'object' || cObj[rawKey] !== '')
          ) {
            return {
              resolved: true,
              category: cName,
              field: rawKey,
              value: cObj[rawKey],
              matchType: 'exact_property',
            }
          }
        }
        // (b) Correspondência semântica via sinônimos
        for (var si = 0; si < SEMANTIC_CONCEPTS.length; si++) {
          var sc = SEMANTIC_CONCEPTS[si]
          for (var yi = 0; yi < sc.synonyms.length; yi++) {
            if (normKey === normalizeSemanticStr(sc.synonyms[yi])) {
              var val = semanticContext[sc.targetCategory]
                ? semanticContext[sc.targetCategory][sc.targetField]
                : undefined
              if (val !== undefined && val !== null && (typeof val === 'object' || val !== '')) {
                return {
                  resolved: true,
                  category: sc.targetCategory,
                  field: sc.targetField,
                  value: val,
                  matchType: 'semantic_synonym',
                }
              }
            }
          }
        }

        // (c) Correspondência semântica por ordem de tokens (ex: "total_investment" = "investment_total")
        var sortedKey = keyTokens.slice().sort().join(' ')
        for (var ti = 0; ti < SEMANTIC_CONCEPTS.length; ti++) {
          var tc = SEMANTIC_CONCEPTS[ti]
          for (var ty = 0; ty < tc.synonyms.length; ty++) {
            var synTokens = getSemanticTokenList(tc.synonyms[ty])
            if (sortedKey === synTokens.slice().sort().join(' ') && sortedKey.length > 0) {
              var valT = semanticContext[tc.targetCategory]
                ? semanticContext[tc.targetCategory][tc.targetField]
                : undefined
              if (
                valT !== undefined &&
                valT !== null &&
                (typeof valT === 'object' || valT !== '')
              ) {
                return {
                  resolved: true,
                  category: tc.targetCategory,
                  field: tc.targetField,
                  value: valT,
                  matchType: 'semantic_token_order',
                }
              }
            }
          }
        }

        // (d) Correspondência por palavras-chave com penalização de palavras negativas
        var bestMatch = null
        var bestScore = 0
        for (var ki = 0; ki < SEMANTIC_CONCEPTS.length; ki++) {
          var kc = SEMANTIC_CONCEPTS[ki]
          var hasNeg = false
          for (var ni = 0; ni < kc.negativeKeywords.length; ni++) {
            if (normKey.indexOf(kc.negativeKeywords[ni]) !== -1) {
              hasNeg = true
              break
            }
          }
          if (hasNeg) continue

          var score = 0
          for (var kwi = 0; kwi < kc.keywords.length; kwi++) {
            if (normKey.indexOf(kc.keywords[kwi]) !== -1) score++
          }

          if (score > 0 && score > bestScore) {
            var valK = semanticContext[kc.targetCategory]
              ? semanticContext[kc.targetCategory][kc.targetField]
              : undefined
            if (valK !== undefined && valK !== null && (typeof valK === 'object' || valK !== '')) {
              bestScore = score
              bestMatch = {
                resolved: true,
                category: kc.targetCategory,
                field: kc.targetField,
                value: valK,
                matchType: 'semantic_keyword',
              }
            }
          }
        }

        if (bestMatch) return bestMatch
        return { resolved: false }
      }

      // Inicializa enriquecimento base com aliases padrão
      const enrichedLead = Object.assign({}, semanticContext.lead, rawLead)
      const enrichedSizing = Object.assign({}, semanticContext.sizing, rawSizing)
      const enrichedFinancial = Object.assign({}, semanticContext.financial, rawFinancial)
      const enrichedNegotiation = Object.assign({}, semanticContext.negotiation, rawNegotiation)

      // Se houver variable_schema.dynamic no contrato, processa cada variável
      var templateDynamicSchema = null
      if (
        typeof listRes !== 'undefined' &&
        listRes &&
        listRes.json &&
        Array.isArray(listRes.json.templates)
      ) {
        var currentTpl = listRes.json.templates.find((t) => t.id === templateId)
        if (currentTpl && currentTpl.variable_schema && currentTpl.variable_schema.dynamic) {
          templateDynamicSchema = currentTpl.variable_schema.dynamic
        }
      }

      var dynamicKeysToResolve = []
      if (Array.isArray(templateDynamicSchema)) {
        for (var di = 0; di < templateDynamicSchema.length; di++) {
          var dItem = templateDynamicSchema[di]
          var dKey = typeof dItem === 'string' ? dItem : dItem.key || dItem.name || ''
          if (dKey) dynamicKeysToResolve.push(dKey)
        }
      } else if (templateDynamicSchema && typeof templateDynamicSchema === 'object') {
        dynamicKeysToResolve = Object.keys(templateDynamicSchema)
      }

      // -------------------------------------------------------------------------
      // TEMPLATE 4: payload específico — equipamentos resumidos (módulo qtd × Wp,
      // potência total kWp, inversor kW/marca/modelo, insumos; SEM tensões do
      // inversor), projeção de economia nos marcos Hoje/5/10/15/20/25 anos,
      // conta mínima após solar e geração anual em MWh. Detectado pelas
      // variáveis dinâmicas exclusivas do template 4 no schema do Gerador.
      // -------------------------------------------------------------------------
      var isTemplate4 = false
      for (var t4i = 0; t4i < dynamicKeysToResolve.length; t4i++) {
        var t4Key = String(dynamicKeysToResolve[t4i])
        if (t4Key === 'min_bill_after_solar' || t4Key === 'annual_generation_mwh') {
          isTemplate4 = true
          break
        }
      }
      // Detecção via contrato (mesmo critério do proxy templates_list): NUNCA
      // substring '4' no id (ids são aleatórios — 'b04lnty24fpa1oj' não contém '4').
      if (!isTemplate4 && typeof isTemplate4Gen !== 'undefined' && isTemplate4Gen) {
        isTemplate4 = true
      }
      if (isTemplate4) {
        var t4ModuleEntry = null
        if (realModuleEntry) {
          var t4ModQty = Number(modQty) || 0
          var t4ModPower = Number(cmPower) || 0
          var t4ModSpec =
            t4ModQty > 0 && t4ModPower > 0
              ? t4ModQty + ' × ' + t4ModPower + ' Wp'
              : realModuleEntry.specification
          t4ModuleEntry = {
            item: realModuleEntry.item,
            specification: t4ModSpec,
            quantity: String(t4ModQty > 0 ? t4ModQty : 1),
            warranty: realModuleEntry.warranty || '25 anos',
          }
        }

        var t4NonCoreEntries = []
        for (var t4s = 0; t4s < incomingEquipments.length; t4s++) {
          var t4Inc = incomingEquipments[t4s] || {}
          var t4IncName = normEquipKey(t4Inc.item)
          var t4IncSpec = normEquipKey(t4Inc.specification)
          if (t4IncName === 'potencia instalada') continue
          var t4IsMod =
            t4IncName === GENERIC_MODULE_ITEM ||
            t4IncSpec === GENERIC_MODULE_SPEC ||
            (realModuleEntry && t4IncName === normEquipKey(realModuleEntry.item))
          var t4IsInv = t4IncName === GENERIC_INVERTER_ITEM || t4IncSpec === GENERIC_INVERTER_SPEC
          var t4IsDupInv = false
          for (var t4d = 0; t4d < realInverterEntries.length; t4d++) {
            if (t4IncName === normEquipKey(realInverterEntries[t4d].item)) {
              t4IsDupInv = true
              break
            }
          }
          if (!t4IsMod && !t4IsInv && !t4IsDupInv && t4Inc.item) {
            t4NonCoreEntries.push(t4Inc)
          }
        }

        var tpl4Equipments = []
        if (activeEquipmentListStyle === 'none') {
          // Estilo "none": não enviar lista de equipamentos ao Gerador
          delete rawSizing.equipments
          delete enrichedSizing.equipments
          delete semanticContext.sizing.equipments
        } else {
          tpl4Equipments = formatEquipmentsByStyle(
            activeEquipmentListStyle,
            t4ModuleEntry,
            realInverterEntries,
            t4NonCoreEntries,
          )

          rawSizing.equipments = tpl4Equipments
          enrichedSizing.equipments = tpl4Equipments
          semanticContext.sizing.equipments = tpl4Equipments
        }

        // Árvores equivalentes preservadas (CO2 evitado em toneladas × 7)
        var t4Co2Base = Number(co2AvoidedTon) || 0
        if (t4Co2Base <= 0 && estGen > 0) {
          t4Co2Base = Number((estGen * 12 * 0.0000385).toFixed(2))
        }
        var t4TreesEquivalent = Math.round(t4Co2Base * 7)

        // Conta mínima após solar / conta atual / geração anual em MWh
        var t4MinBill = Number(
          rawFinancial.futureMonthlyBill ||
            rawFinancial.future_monthly_bill ||
            rawFinancial.min_bill_after_solar ||
            0,
        )
        var t4CurrentBill = Number(
          rawFinancial.currentMonthlyCost || rawFinancial.current_monthly_bill || 0,
        )
        var t4AnnualMwh = estGen > 0 ? Number(((estGen * 12) / 1000).toFixed(1)) : 0
        rawFinancial.min_bill_after_solar = t4MinBill
        rawFinancial.current_monthly_bill = t4CurrentBill
        rawFinancial.annual_generation_mwh = t4AnnualMwh
        rawFinancial.trees_equivalent = t4TreesEquivalent
        enrichedFinancial.min_bill_after_solar = t4MinBill
        enrichedFinancial.current_monthly_bill = t4CurrentBill
        enrichedFinancial.annual_generation_mwh = t4AnnualMwh
        enrichedFinancial.trees_equivalent = t4TreesEquivalent
        semanticContext.financial.min_bill_after_solar = t4MinBill
        semanticContext.financial.current_monthly_bill = t4CurrentBill
        semanticContext.financial.annual_generation_mwh = t4AnnualMwh
        semanticContext.financial.trees_equivalent = t4TreesEquivalent

        // reduction_pct: % de redução na conta elétrica — fallback cobertur
        // a de consumo (o contrato do template 4 não declara consumo_coverage_pct)
        var t4ReductionPct = Number(consumptionCoveragePct) || 0
        rawFinancial.reduction_pct = t4ReductionPct
        enrichedFinancial.reduction_pct = t4ReductionPct
        semanticContext.financial.reduction_pct = t4ReductionPct

        // Projeção de economia nos marcos Hoje/5/10/15/20/25 anos
        function tpl4FmtMil(rawV) {
          var sign = rawV < 0 ? '-' : '+'
          return sign + Math.round(Math.abs(rawV) / 1000) + ' mil'
        }
        var t4Tbl = Array.isArray(rawFinancial.savings_projection_table)
          ? rawFinancial.savings_projection_table
          : []
        var t4Proj = []
        var t4Cum0 = -Math.abs(Number(totInv) || 0)
        t4Proj.push({
          year: 'Hoje',
          value: Number(totInv) > 0 ? tpl4FmtMil(t4Cum0) : 'R$ 0',
          rawValue: t4Cum0,
          annualSavings: 0,
          cumulativeSavings: t4Cum0,
        })
        var t4Milestones = [5, 10, 15, 20, 25]
        for (var t4m = 0; t4m < t4Milestones.length; t4m++) {
          var t4Year = t4Milestones[t4m]
          var t4Row = null
          for (var t4r = 0; t4r < t4Tbl.length; t4r++) {
            if (Number(t4Tbl[t4r] && t4Tbl[t4r].year) === t4Year) {
              t4Row = t4Tbl[t4r]
              break
            }
          }
          if (t4Row) {
            var t4Cum = Number(t4Row.cumulativeSavings) || 0
            t4Proj.push({
              year: t4Year + ' anos',
              value: tpl4FmtMil(t4Cum),
              rawValue: t4Cum,
              annualSavings: Number(t4Row.annualSavings) || 0,
              cumulativeSavings: t4Cum,
            })
          } else if (annSav > 0) {
            var t4CumF = Number((annSav * t4Year).toFixed(2))
            t4Proj.push({
              year: t4Year + ' anos',
              value: tpl4FmtMil(t4CumF),
              rawValue: t4CumF,
              annualSavings: Number(annSav.toFixed(2)),
              cumulativeSavings: t4CumF,
            })
          }
        }
        rawFinancial.savings_projection = t4Proj
        enrichedFinancial.savings_projection = t4Proj
        semanticContext.financial.savings_projection = t4Proj
      }

      if (omitEquipments) {
        // Estilo "none": enriquecido também sem equipments
        delete enrichedSizing.equipments
      }

      // Raiz completa de dados da negociação para suporte a dot-notation manual
      const crmDataRoot = {
        lead: enrichedLead,
        negotiation: enrichedNegotiation,
        sizing: enrichedSizing,
        financial: enrichedFinancial,
        raw: {
          lead: rawLead,
          negotiation: rawNegotiation,
          sizing: rawSizing,
          financial: rawFinancial,
        },
      }

      var resolvedReport = {}
      var unresolvedReport = []
      var resolvedDynamic = {}

      for (var ri = 0; ri < dynamicKeysToResolve.length; ri++) {
        var kToRes = dynamicKeysToResolve[ri]
        var manualPath = manualDynamicMappings ? manualDynamicMappings[kToRes] : null

        // 1. Ordem de resolução: Mapeamento Manual do ADM (se configurado e não vazio)
        var manualValue = undefined
        if (manualPath && typeof manualPath === 'string' && manualPath.trim() !== '') {
          var pClean = manualPath.trim()
          manualValue = getValueByPath(crmDataRoot, pClean)
          if (manualValue === undefined) {
            manualValue = getValueByPath(semanticContext, pClean)
          }
          if (manualValue === undefined) {
            // Tenta nos objetos individuais
            manualValue =
              getValueByPath(enrichedFinancial, pClean) ||
              getValueByPath(enrichedSizing, pClean) ||
              getValueByPath(enrichedLead, pClean) ||
              getValueByPath(enrichedNegotiation, pClean)
          }

          if (manualValue !== undefined && manualValue !== null && manualValue !== '') {
            resolvedReport[kToRes] = {
              category: 'manual',
              field: pClean,
              matchType: 'manual_override',
              value: manualValue,
            }
            resolvedDynamic[kToRes] = manualValue
            // Enriquecer todas as categorias do payload para o template
            enrichedLead[kToRes] = manualValue
            enrichedSizing[kToRes] = manualValue
            enrichedFinancial[kToRes] = manualValue
            enrichedNegotiation[kToRes] = manualValue
            continue
          }
        }

        // 2 & 3. Correspondência Exata e Mapeador Semântico Automático
        var resObj = resolveSemanticValue(kToRes)
        if (resObj.resolved) {
          resolvedReport[kToRes] = {
            category: resObj.category,
            field: resObj.field,
            matchType: resObj.matchType,
            value: resObj.value,
          }
          resolvedDynamic[kToRes] = resObj.value
          if (resObj.category === 'lead') enrichedLead[kToRes] = resObj.value
          else if (resObj.category === 'sizing') enrichedSizing[kToRes] = resObj.value
          else if (resObj.category === 'financial') enrichedFinancial[kToRes] = resObj.value
          else if (resObj.category === 'negotiation') enrichedNegotiation[kToRes] = resObj.value
          else {
            enrichedSizing[kToRes] = resObj.value
            enrichedFinancial[kToRes] = resObj.value
            enrichedNegotiation[kToRes] = resObj.value
          }
        } else {
          unresolvedReport.push(kToRes)
        }
      }

      // Campos que o contrato do Gerador declara como ARRAY (variable_schema
      // dynamic com type/kind 'array'): se a resolução (mapeamento manual do
      // ADM ou semântica) produziu um escalar (string/número/booleano),
      // encapsula em array de 1 elemento — sem isso o Gerador sanitiza o
      // campo e o substitui por valores mock. Valores que já são array (ou
      // objetos) passam intactos — nunca array de array.
      function coerceScalarToArrayForGenerator(v) {
        if (v === undefined || v === null) return v
        if (Array.isArray(v)) return v
        if (typeof v === 'object') return v
        return [v]
      }
      var arrayTypedDynamicKeys = {}
      if (Array.isArray(templateDynamicSchema)) {
        for (var ari = 0; ari < templateDynamicSchema.length; ari++) {
          var arItem = templateDynamicSchema[ari]
          if (!arItem || typeof arItem === 'string') continue
          var arKey = arItem.key || arItem.name || ''
          var arType = String(arItem.type || arItem.kind || '').toLowerCase()
          if (arKey && arType.indexOf('array') !== -1) arrayTypedDynamicKeys[arKey] = true
        }
      } else if (templateDynamicSchema && typeof templateDynamicSchema === 'object') {
        for (var atk in templateDynamicSchema) {
          var atItem = templateDynamicSchema[atk]
          var atType =
            atItem && typeof atItem === 'object'
              ? String(atItem.type || atItem.kind || '').toLowerCase()
              : ''
          if (atType.indexOf('array') !== -1) arrayTypedDynamicKeys[atk] = true
        }
      }
      for (var coercedKey in arrayTypedDynamicKeys) {
        if (resolvedDynamic[coercedKey] === undefined) continue
        var coercedVal = coerceScalarToArrayForGenerator(resolvedDynamic[coercedKey])
        resolvedDynamic[coercedKey] = coercedVal
        if (resolvedReport[coercedKey]) resolvedReport[coercedKey].value = coercedVal
        if (enrichedLead[coercedKey] !== undefined) enrichedLead[coercedKey] = coercedVal
        if (enrichedSizing[coercedKey] !== undefined) enrichedSizing[coercedKey] = coercedVal
        if (enrichedFinancial[coercedKey] !== undefined) enrichedFinancial[coercedKey] = coercedVal
        if (enrichedNegotiation[coercedKey] !== undefined)
          enrichedNegotiation[coercedKey] = coercedVal
      }

      // Espelhar variáveis dinâmicas em fixed_data se o schema fixed do template as declarar
      if (isTemplate4 && typeof isTemplate4 === 'boolean') {
        // Template 4: sem schema fixed declarado no contrato, mas o Gerador usa
        // primaryColor/secondaryColor/company_name/cnpj/email/useful_life_years/
        // included_items/premises_notes. Resolução por CADEIA POR CHAVE (mesma
        // cadeia do regenerator e do wizard): para cada chave, a primeira fonte
        // com valor vence — 1) rawFixedData (snapshot/body.fixed_data) →
        // 2) templates_config[templateId] (Campos fixos) → 3) settings.branding
        // (legado) → 4) companies (logo/name/email/cnpj).
        var t4CompanyRec = null
        try {
          var t4CfgRaw = companyProposalSettingsRecord
            ? companyProposalSettingsRecord.get('templates_config')
            : null
          if (typeof t4CfgRaw === 'string') {
            try {
              t4CfgRaw = JSON.parse(t4CfgRaw)
            } catch (_) {}
          }
          var t4Cfg =
            t4CfgRaw && typeof t4CfgRaw === 'object' ? t4CfgRaw[templateId] || t4CfgRaw : null
          if (!t4Cfg || typeof t4Cfg !== 'object') t4Cfg = null

          var t4Branding = companyProposalSettingsRecord
            ? companyProposalSettingsRecord.get('branding')
            : null
          if (typeof t4Branding === 'string') {
            try {
              t4Branding = JSON.parse(t4Branding)
            } catch (_) {
              t4Branding = null
            }
          }
          if (!t4Branding || typeof t4Branding !== 'object') t4Branding = null

          var t4FixedKeys = [
            'logo',
            'primaryColor',
            'secondaryColor',
            'company_name',
            'cnpj',
            'email',
            'useful_life_years',
            'included_items',
            'premises_notes',
          ]
          for (var t4fk = 0; t4fk < t4FixedKeys.length; t4fk++) {
            var t4fkKey = t4FixedKeys[t4fk]
            if (rawFixedData[t4fkKey] !== undefined && rawFixedData[t4fkKey] !== '') continue
            var t4fkVal = t4Cfg && t4Cfg[t4fkKey] !== undefined ? t4Cfg[t4fkKey] : undefined
            if (t4fkVal === undefined || t4fkVal === null || t4fkVal === '') {
              t4fkVal =
                t4Branding && t4Branding[t4fkKey] !== undefined ? t4Branding[t4fkKey] : undefined
            }
            if ((t4fkVal === undefined || t4fkVal === null || t4fkVal === '') && companyId) {
              try {
                if (!t4CompanyRec) {
                  t4CompanyRec = $app.findFirstRecordByFilter(
                    'companies',
                    "id = '" + companyId + "'",
                  )
                }
                if (t4CompanyRec) {
                  if (t4fkKey === 'logo' && t4CompanyRec.getString('logo')) {
                    t4fkVal = $app.fileUrl(t4CompanyRec, t4CompanyRec.getString('logo'))
                  } else if (t4fkKey === 'company_name') {
                    t4fkVal = t4CompanyRec.getString('name')
                  } else if (t4fkKey === 'email') {
                    t4fkVal = t4CompanyRec.getString('email')
                  } else if (t4fkKey === 'cnpj') {
                    t4fkVal = t4CompanyRec.getString('cnpj')
                  }
                }
              } catch (t4CompChainErr) {
                safeLogWarn(
                  'Aviso ao buscar fallback companies p/ fixed_data do t4',
                  String(t4CompChainErr),
                )
              }
            }
            if (t4fkVal !== undefined && t4fkVal !== null && t4fkVal !== '') {
              rawFixedData[t4fkKey] = t4fkVal
            }
          }
        } catch (t4CfgErr) {
          safeLogWarn('Aviso ao resolver cadeia de fixed_data/branding do t4', String(t4CfgErr))
        }
        // primary/secondary color default se nem o schema nem o config trouxeram
        if (!rawFixedData['primaryColor']) rawFixedData['primaryColor'] = '#16a34a'
        if (!rawFixedData['secondaryColor']) rawFixedData['secondaryColor'] = '#22c55e'
        if (!rawFixedData['useful_life_years']) rawFixedData['useful_life_years'] = '25 anos'
      }
      if (
        currentTpl &&
        currentTpl.variable_schema &&
        Array.isArray(currentTpl.variable_schema.fixed)
      ) {
        for (var fxi = 0; fxi < currentTpl.variable_schema.fixed.length; fxi++) {
          var fixKey = currentTpl.variable_schema.fixed[fxi].key
          if (
            fixKey &&
            rawFixedData[fixKey] === undefined &&
            resolvedDynamic[fixKey] !== undefined
          ) {
            rawFixedData[fixKey] = resolvedDynamic[fixKey]
          }
        }
      }

      // Log seguro das variáveis dinâmicas resolvidas e não resolvidas
      safeLogInfo('Relatório de Mapeamento Semântico de Variáveis Dinâmicas', {
        template_id: templateId,
        total_dynamic: dynamicKeysToResolve.length,
        resolved_count: Object.keys(resolvedReport).length,
        unresolved_count: unresolvedReport.length,
        resolved: resolvedReport,
        unresolved: unresolvedReport,
      })

      // Garantia final: TODOS os valores financeiros saem com no máximo 2 casas
      // decimais (payload ao Gerador e snapshot_data da proposta no CRM).
      const roundedFinancial = roundFinancialDeepJS(enrichedFinancial)

      const payload = {
        template_id: templateId,
        external_id: externalId,
        fixed_data: rawFixedData,
        lead: enrichedLead,
        negotiation: enrichedNegotiation,
        sizing: enrichedSizing,
        financial: roundedFinancial,
        dynamic: resolvedDynamic,
      }

      // Atualizar o snapshot da proposta no CRM gravando o payload completo com metadados de resolução
      if (externalId) {
        try {
          const propToUpdate = $app.findFirstRecordByFilter(
            'proposals',
            "id = '" + externalId + "'",
          )
          if (propToUpdate) {
            let currentSnap = {}
            try {
              const rawSnap = propToUpdate.get('snapshot_data')
              if (typeof rawSnap === 'string') currentSnap = JSON.parse(rawSnap)
              else if (rawSnap && typeof rawSnap === 'object') currentSnap = rawSnap
            } catch (_) {}

            const mergedSnap = Object.assign({}, currentSnap, {
              template_id: templateId,
              external_id: externalId,
              fixed_data: rawFixedData,
              lead: enrichedLead,
              negotiation: enrichedNegotiation,
              sizing: enrichedSizing,
              financial: roundedFinancial,
              dynamic: resolvedDynamic,
              resolution_report: resolvedReport,
              unresolved_report: unresolvedReport,
              manual_mappings: manualDynamicMappings,
            })
            propToUpdate.set('snapshot_data', mergedSnap)
            $app.save(propToUpdate)
          }
        } catch (snapErr) {
          safeLogWarn(
            'Aviso ao sincronizar snapshot_data com relatório de resolução',
            String(snapErr),
          )
        }
      }
      let bodyStr = '{}'
      try {
        bodyStr = JSON.stringify(payload)
      } catch (_) {}

      const authHeaders = resolveAuthHeaders(proposalAuthConfig, apiSecret)
      const requestHeaders = Object.assign({}, authHeaders, {
        'Content-Type': 'application/json; charset=utf-8',
      })

      safeLogInfo('Disparando chamada de criação de proposta para o Gerador (tentativa 1)', {
        url: finalUrl,
        method: createMethod,
        headers: sanitizeHeadersForLog(requestHeaders),
      })

      let res
      try {
        res = $http.send({
          url: finalUrl,
          method: createMethod,
          headers: requestHeaders,
          body: bodyStr,
          timeout: 30,
        })
      } catch (err) {
        safeLogWarn(
          'Falha na chamada de criação via URL derivada do contract, tentando fallback com URL fixa',
          {
            error: String(err),
            url: finalUrl,
          },
        )

        // 3. Retry com fallback: caminho fixo sabidamente acessível
        const fallbackUrl = generatorUrl + '/backend/v1/proposals'
        const fallbackHeaders = {
          'Content-Type': 'application/json; charset=utf-8',
        }
        if (apiSecret) {
          fallbackHeaders['x-api-secret'] = apiSecret
        }

        safeLogInfo(
          'Disparando chamada de criação de proposta para o Gerador (tentativa 2 - fallback)',
          {
            url: fallbackUrl,
            method: 'POST',
            headers: sanitizeHeadersForLog(fallbackHeaders),
          },
        )

        try {
          res = $http.send({
            url: fallbackUrl,
            method: 'POST',
            headers: fallbackHeaders,
            body: bodyStr,
            timeout: 30,
          })
        } catch (fallbackErr) {
          safeLogError(
            'Falha ao conectar com o Gerador de Propostas (create_proposal) após fallback',
            {
              error_tentativa_1: String(err),
              url_tentativa_1: finalUrl,
              error_tentativa_2: String(fallbackErr),
              url_tentativa_2: fallbackUrl,
            },
          )
          return e.json(502, { message: 'Falha ao conectar com o Gerador de Propostas.' })
        }
      }

      // 2 (c) e 3: Tratar erro >= 400 com log do corpo cru e propagação fiel ao frontend
      if (res.statusCode >= 400) {
        let rawBody = ''
        try {
          if (typeof res.raw === 'string') {
            rawBody = res.raw
          } else if (res.json) {
            rawBody = JSON.stringify(res.json)
          } else if (res.body) {
            rawBody = String(res.body)
          }
        } catch (_) {
          rawBody = String(res.body || '')
        }

        safeLogError('Gerador retornou erro na criação de proposta', {
          status: res.statusCode,
          raw_body: rawBody,
          template_id: templateId,
          external_id: externalId,
        })

        // Se a resposta for JSON estruturado válido, devolve o corpo completo do Gerador
        if (res.json && typeof res.json === 'object' && Object.keys(res.json).length > 0) {
          return e.json(res.statusCode, res.json)
        }

        // Se não for JSON válido ou estiver vazio
        return e.json(res.statusCode, {
          message: 'Erro do Gerador (status ' + res.statusCode + ')',
          detail: rawBody || 'Nenhum detalhe retornado pelo gerador.',
        })
      }

      const result = res.json || {}
      if (result && result.view_url) {
        let viewUrl = String(result.view_url)
        // Reescrever domínio para generatorPublicUrl preservando path e query
        if (viewUrl.indexOf('http://') === 0 || viewUrl.indexOf('https://') === 0) {
          try {
            const slashIdx = viewUrl.indexOf('/', 8) // após https:// ou http://
            const pathAndQuery = slashIdx !== -1 ? viewUrl.substring(slashIdx) : ''
            result.view_url = generatorPublicUrl + pathAndQuery
          } catch (_) {
            result.view_url = viewUrl
          }
        } else {
          if (viewUrl.charAt(0) !== '/') {
            viewUrl = '/' + viewUrl
          }
          result.view_url = generatorPublicUrl + viewUrl
        }
      }

      if (e.response && e.response.header) {
        try {
          e.response.header().set('Content-Type', 'application/json; charset=utf-8')
        } catch (_) {}
      }

      return e.json(200, result)
    } catch (globalErr) {
      try {
        $app
          .logger()
          .error('Exceção não capturada no handler generate-external', 'error', String(globalErr))
      } catch (_) {}
      return e.json(500, {
        message: 'Erro interno ao gerar proposta.',
        detail: String(globalErr),
      })
    }
  },
  $apis.requireAuth(),
)
