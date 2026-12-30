# Azure Deployment Guide

This guide explains how to deploy the DPS Badminton Scoring application to Azure App Service.

## Option 1: Automated Deployment via GitHub Actions (Recommended)

### Prerequisites
- Azure account with active subscription
- GitHub repository with the code

### Step 1: Create Azure App Service

1. Log in to [Azure Portal](https://portal.azure.com)
2. Click "Create a resource" → search for "Web App"
3. Fill in the details:
   - **Resource Group**: Create a new one (e.g., `dps-badminton-rg`)
   - **Web App name**: `dps-badminton-scoring` (or your preferred name)
   - **Runtime stack**: Node.js 22 LTS
   - **Region**: Choose a region close to your users
   - **Pricing tier**: Free (F1) or Standard (S1) for production
4. Click "Create" and wait for deployment to complete

### Step 2: Get Publish Profile

1. Go to your App Service in Azure Portal
2. In the left menu, click "Get publish profile"
3. Download the `.PublishSettings` file
4. Open it and copy the `<publishProfile>` section content
5. Go to your GitHub repository → Settings → Secrets and variables → Actions
6. Add a new secret named `AZURE_WEBAPP_PUBLISH_PROFILE`
7. Paste the publish profile content as the secret value
8. Update the workflow file `.github/workflows/azure-deploy.yml`:
   - Change `AZURE_WEBAPP_NAME` to match your App Service name

### Step 3: Configure Environment Variables

1. Go to your App Service in Azure Portal
2. Click "Configuration" → "Environment variables"
3. Add the following variables:

   | Name | Value | Notes |
   |------|-------|-------|
   | `PORT` | `80` | Azure App Service uses port 80 |
   | `DEFAULT_PASSWORD` | `your-secure-password` | Change from default 123456 |
   | `OCI_PAR_URL` | `your-oci-par-url` | Optional: for OCI Object Storage |
   | `OCI_PAR_FOLDER` | `folder-name` | Optional: OCI folder name |

4. Click "Save"

### Step 4: Deploy

1. Push your changes to GitHub
2. Go to the "Actions" tab in your GitHub repository
3. The workflow will automatically run and deploy to Azure
4. Monitor the deployment in the Actions tab

### Step 5: Access Your App

Your app will be available at:
```
https://<your-app-name>.azurewebsites.net
```

---

## Option 2: Manual Deployment via VS Code

### Prerequisites
- [Azure App Service extension](https://marketplace.visualstudio.com/items?name=ms-azuretools.vscode-azureappservice) for VS Code
- Azure account

### Steps

1. **Install VS Code Extension**
   - Open VS Code
   - Go to Extensions (Ctrl+Shift+X)
   - Search for "Azure App Service"
   - Install the extension by Microsoft

2. **Sign in to Azure**
   - Press Ctrl+Shift+P
   - Type "Azure: Sign In"
   - Sign in with your Azure account

3. **Create App Service**
   - Press Ctrl+Shift+P
   - Type "Azure App Service: Create New Web App"
   - Follow the prompts:
     - **Subscription**: Choose your subscription
     - **Web App name**: Enter a unique name
     - **Runtime stack**: Node.js 22 LTS
     - **Operating System**: Linux (recommended)
     - **Region**: Choose a region
     - **Pricing tier**: Free (F1) or Standard (S1)
     - **Resource Group**: Create new or use existing

4. **Deploy**
   - Right-click on your project folder in VS Code
   - Select "Deploy to Web App"
   - Choose your newly created App Service
   - Wait for deployment to complete

5. **Configure Environment Variables**
   - In VS Code, right-click your App Service
   - Select "Open in Portal"
   - Go to "Configuration" → "Environment variables"
   - Add the variables listed in Option 1, Step 3
   - Click "Save"

6. **Restart the App**
   - In the Azure Portal, click "Restart" on your App Service overview

---

## Option 3: Manual Deployment via Azure CLI

### Prerequisites
- [Azure CLI](https://docs.microsoft.com/cli/azure/install-azure-cli) installed
- Azure account

### Steps

1. **Login to Azure**
   ```bash
   az login
   ```

2. **Create Resource Group**
   ```bash
   az group create \
     --name dps-badminton-rg \
     --location eastus
   ```

3. **Create App Service Plan**
   ```bash
   az appservice plan create \
     --name dps-badminton-plan \
     --resource-group dps-badminton-rg \
     --sku B1 \
     --is-linux
   ```

4. **Create Web App**
   ```bash
   az webapp create \
     --name dps-badminton-scoring \
     --resource-group dps-badminton-rg \
     --plan dps-badminton-plan \
     --runtime "NODE|22-lts"
   ```

5. **Configure Environment Variables**
   ```bash
   az webapp config appsettings set \
     --resource-group dps-badminton-rg \
     --name dps-badminton-scoring \
     --settings PORT=80 DEFAULT_PASSWORD=your-secure-password
   ```

6. **Deploy Code**
   ```bash
   az webapp up \
     --name dps-badminton-scoring \
     --resource-group dps-badminton-rg \
     --sku B1 \
     --runtime "NODE|22-lts"
   ```

7. **Access Your App**
   ```bash
   az webapp browse \
     --name dps-badminton-scoring \
     --resource-group dps-badminton-rg
   ```

---

## Post-Deployment Configuration

### 1. Update OCI Configuration (Optional)

If using OCI Object Storage:
- Add `OCI_PAR_URL` and `OCI_PAR_FOLDER` to environment variables
- Restart the App Service

### 2. Set Up Custom Domain (Optional)

1. Go to your App Service in Azure Portal
2. Click "Custom domains" in the left menu
3. Add your custom domain
4. Follow the DNS verification steps

### 3. Enable HTTPS (Recommended)

1. Go to your App Service in Azure Portal
2. Click "TLS/SSL settings"
3. Click "Create App Service managed certificate"
4. Follow the prompts to enable HTTPS

### 4. Monitor and Logs

- **Application Logs**: Enable in Azure Portal → Monitor → App Service logs
- **Stream Logs**: View in VS Code or Azure CLI: `az webapp log tail`
- **Metrics**: Monitor in Azure Portal → Monitor → Metrics

---

## Troubleshooting

### App won't start
- Check the deployment logs in Azure Portal
- Verify Node.js version matches (22.x)
- Check environment variables are set correctly

### OCI not working
- Verify `OCI_PAR_URL` is set in environment variables
- Check the PAR URL has correct permissions (Read/Write)
- Test the PAR URL in a browser first

### Port issues
- Azure App Service uses port 80 by default
- The app automatically uses the PORT environment variable

### Data persistence
- Azure App Service file system is ephemeral
- Use OCI Object Storage for persistent data
- Local data files will be reset on restart

---

## Cost Considerations

- **Free Tier (F1)**: Free, but limited resources
- **Standard Tier (S1)**: ~$74/month, recommended for production
- **Premium Tier (P1)**: ~$148/month, for high traffic

For a school tournament, the Free Tier or Standard Tier should be sufficient.

---

## Security Best Practices

1. **Change default password** - Set `DEFAULT_PASSWORD` to a secure value
2. **Use HTTPS** - Enable managed certificate
3. **Restrict access** - Use Azure App Service authentication if needed
4. **Monitor logs** - Regularly review application logs
5. **Backup data** - OCI Object Storage provides backup
6. **Update dependencies** - Regularly run `npm audit fix`

---

## Support

- Azure Documentation: https://docs.microsoft.com/azure/app-service/
- GitHub Actions for Azure: https://github.com/Azure/webapps-deploy
- Node.js on Azure: https://docs.microsoft.com/azure/app-service/configure-language-nodejs
